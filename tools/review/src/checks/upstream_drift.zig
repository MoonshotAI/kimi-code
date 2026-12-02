const std = @import("std");
const Io = std.Io;

const check = @import("../check.zig");
const fsutil = @import("../fsutil.zig");
const proc = @import("../proc.zig");

/// Files the fork deliberately does not carry, one path per line. Both halves
/// of this check report what is not listed here: a file this branch dropped
/// since the merge base, and a file upstream added after the fork point that
/// this branch never carried. An accidental drop during a merge then stands out
/// instead of blending into the intentional ones.
const ALLOWLIST_PATH = "tools/review/upstream-drift-allow.txt";

/// The ref this check diffs against. A fork that never fetched `upstream`
/// cannot answer the question at all, which is reported rather than passed.
const UPSTREAM_REF = "upstream/main";

/// Paths that are never a gap, whatever upstream does with them.
///
/// Upstream's own changesets are consumed by upstream's release and never
/// become part of this fork's tree, so an upstream changeset this branch never
/// carried is not something to port. The deletion half reasons the same way: a
/// changeset removed on one line and added on the other is not drift.
const EXEMPT_PREFIXES = [_][]const u8{".changeset/"};

pub fn run(ctx: *check.Context) !void {
    // Probed separately from the drift set so a missing upstream remote still
    // reports the command that fixes it rather than a bare error name.
    const base = proc.run(ctx.alloc, ctx.io, ctx.root_dir, &.{
        "git", "merge-base", UPSTREAM_REF, "HEAD",
    }) catch |e| {
        try reportSkipped(ctx, "git could not be run", @errorName(e));
        return;
    };
    defer base.deinit(ctx.alloc);

    if (!base.ok()) {
        try reportSkipped(
            ctx,
            "the upstream ref is unavailable, so no dropped file could be detected",
            "run `git fetch upstream main` (the check needs a common ancestor with HEAD)",
        );
        return;
    }

    const allow = fsutil.readFileAllocOrNull(ctx.alloc, ctx.io, ctx.root_dir, ALLOWLIST_PATH) orelse "";
    defer if (allow.len > 0) ctx.alloc.free(allow);

    const drift = driftAgainstUpstream(ctx.alloc, ctx.io, ctx.root_dir, UPSTREAM_REF) catch |e| {
        try reportUnrunnable(ctx, e);
        return;
    };
    defer freeDeletions(ctx.alloc, drift);

    for (drift) |path| {
        if (isAllowed(allow, path)) continue;

        try ctx.report.add(.{
            .check = "upstream-drift",
            .severity = .err,
            .file = try ctx.alloc.dupe(u8, path),
            .message = "upstream carries this file but this branch does not",
            .evidence = try std.fmt.allocPrint(
                ctx.alloc,
                "add it to {s} if the removal is intentional",
                .{ALLOWLIST_PATH},
            ),
        });
    }

    const additions = additionsAgainstUpstream(ctx.alloc, ctx.io, ctx.root_dir, UPSTREAM_REF) catch |e| {
        try reportUnrunnable(ctx, e);
        return;
    };
    defer freeAdditions(ctx.alloc, additions);

    for (additions) |addition| {
        if (isAllowed(allow, addition.path)) continue;
        if (isExempt(addition.path)) continue;

        // `warn`, not `err`: this half is the class the check could not see at
        // all until now, so it is reported before it is triaged. Failing the
        // build on it today would mean adding every unported upstream file to
        // the allow list to get a green run, which is the opposite of what the
        // list is for. The allow list silences a path once the omission is
        // decided; until then the gap stays visible in every run.
        try ctx.report.add(.{
            .check = "upstream-drift",
            .severity = .warn,
            .file = try ctx.alloc.dupe(u8, addition.path),
            .message = if (addition.dropped)
                "this branch carried this file and no longer does, and upstream still carries it"
            else
                "upstream added this file after the fork point and this branch never carried it",
            .evidence = try std.fmt.allocPrint(
                ctx.alloc,
                "port it, or add it to {s} if the omission is deliberate",
                .{ALLOWLIST_PATH},
            ),
        });
    }
}

/// A path upstream added after the fork point that this branch does not carry.
const Addition = struct {
    path: []const u8,
    /// True when this branch had the path at some point and no longer does.
    /// Such a drop is invisible to the deletion-set half: a path this branch
    /// itself added after the fork point never appears in `diff base..HEAD`
    /// as a deletion, because it was never in the base tree.
    dropped: bool,
};

/// The paths upstream added after the fork point that this branch does not
/// carry — the half the deletion set cannot answer.
///
/// The deletion half asks what this branch dropped since the merge base, so a
/// file upstream created after the fork point is not in it: this branch never
/// had it, so it was never deleted. Upstream additions were therefore
/// structurally invisible, and a file upstream added that nobody ported could
/// not be reported at all.
///
/// `dropped` separates the two ways a path can be missing here. A path the
/// fork never touched is an unported upstream addition; a path the fork
/// carried and then removed is a drop, which belongs with the drift findings
/// even though the deletion set cannot see it.
fn additionsAgainstUpstream(
    alloc: std.mem.Allocator,
    io: Io,
    cwd: Io.Dir,
    upstream_ref: []const u8,
) ![]const Addition {
    const base = try proc.run(alloc, io, cwd, &.{ "git", "merge-base", upstream_ref, "HEAD" });
    defer alloc.free(base.stdout);
    defer alloc.free(base.stderr);
    if (base.exit_code != 0) return error.NoMergeBase;

    const merge_base = std.mem.trim(u8, base.stdout, " \t\r\n");
    if (merge_base.len == 0) return error.NoMergeBase;

    // `--no-renames` on both diffs: a path upstream moved is a rename there,
    // and rename detection would hide the new path from `--diff-filter=A`
    // exactly as it hides a moved path from the deletion half. Every path is
    // classified by whether it exists instead.
    const added_upstream = try diffAdded(alloc, io, cwd, merge_base, upstream_ref);
    defer alloc.free(added_upstream.stdout);
    defer alloc.free(added_upstream.stderr);
    if (added_upstream.exit_code != 0) return error.DiffFailed;

    const upstream_has = try diffAdded(alloc, io, cwd, "HEAD", upstream_ref);
    defer alloc.free(upstream_has.stdout);
    defer alloc.free(upstream_has.stderr);
    if (upstream_has.exit_code != 0) return error.DiffFailed;

    const range = try std.fmt.allocPrint(alloc, "{s}..HEAD", .{merge_base});
    defer alloc.free(range);

    // `--diff-merges=first-parent`: a plain `git log --name-only` prints no
    // diff for a merge commit, so a path introduced only by a merge would be
    // missing here and a carried-then-dropped path would read as never carried.
    const touched = try proc.run(alloc, io, cwd, &.{
        "git", "-c",       "core.quotePath=false",
        "log",  "--format=", "--diff-merges=first-parent", "--name-only", "--no-renames", range,
    });
    defer alloc.free(touched.stdout);
    defer alloc.free(touched.stderr);
    if (touched.exit_code != 0) return error.DiffFailed;

    var touched_paths: std.StringHashMap(void) = .init(alloc);
    defer touched_paths.deinit();
    var touched_lines = std.mem.splitScalar(u8, touched.stdout, '\n');
    while (touched_lines.next()) |raw| {
        const path = std.mem.trim(u8, raw, " \r");
        if (path.len == 0) continue;
        try touched_paths.put(path, {});
    }

    var out: std.ArrayList(Addition) = .empty;
    errdefer {
        for (out.items) |item| alloc.free(item.path);
        out.deinit(alloc);
    }
    var lines = std.mem.splitScalar(u8, added_upstream.stdout, '\n');
    while (lines.next()) |raw| {
        const path = std.mem.trim(u8, raw, " \r");
        if (path.len == 0) continue;
        // Present upstream, absent here, and absent at the fork point: what
        // upstream added after the fork point and this branch does not carry.
        if (!isPresent(upstream_has.stdout, path)) continue;
        try out.append(alloc, .{
            .path = try alloc.dupe(u8, path),
            .dropped = touched_paths.contains(path),
        });
    }
    return out.toOwnedSlice(alloc);
}

fn diffAdded(
    alloc: std.mem.Allocator,
    io: Io,
    cwd: Io.Dir,
    from: []const u8,
    to: []const u8,
) !proc.Output {
    return proc.run(alloc, io, cwd, &.{
        "git", "-c", "core.quotePath=false",
        "diff", "--diff-filter=A", "--name-only", "--no-renames", from, to,
    });
}

fn freeAdditions(alloc: std.mem.Allocator, additions: []const Addition) void {
    for (additions) |addition| alloc.free(addition.path);
    alloc.free(additions);
}

/// The check could not answer its question, so it says which one and why.
fn reportUnrunnable(ctx: *check.Context, err: anyerror) !void {
    switch (err) {
        error.NoMergeBase => try reportSkipped(ctx, "no merge base with upstream", "unrelated histories"),
        error.DiffFailed => try reportSkipped(
            ctx,
            "git diff against the merge base failed, so no dropped file could be detected",
            "git diff exited non-zero with no message",
        ),
        else => try reportSkipped(ctx, "git could not be run", @errorName(err)),
    }
}

/// The paths this branch dropped since the merge base that upstream still
/// carries — the check's question apart from the allowlist.
///
/// The base is the merge base, not the upstream tip: `git diff <upstream-tip>
/// HEAD` cannot tell "we deleted it" from "upstream added it after the fork",
/// so every upstream addition would read as a deletion on this branch.
///
/// That diff still answers only half the question, though. "Upstream carries
/// this file but this branch does not" is two-sided, and a path upstream moved
/// is a rename there and a deletion here, so comparing deletion sets would call
/// a moved test drift; the release workflow also consumes each `.changeset/`
/// file on whichever branch releases it, so those deletions match on both lines
/// and would drown the ones that matter.
///
/// The first half is asked directly instead: the paths present upstream and
/// absent here are exactly `--diff-filter=A` from HEAD to the upstream ref.
/// Intersecting the two drops the shared removals and the moves without a
/// per-path `cat-file`.
fn driftAgainstUpstream(
    alloc: std.mem.Allocator,
    io: Io,
    cwd: Io.Dir,
    upstream_ref: []const u8,
) ![]const []const u8 {
    const base = try proc.run(alloc, io, cwd, &.{ "git", "merge-base", upstream_ref, "HEAD" });
    defer alloc.free(base.stdout);
    defer alloc.free(base.stderr);
    if (base.exit_code != 0) return error.NoMergeBase;

    const merge_base = std.mem.trim(u8, base.stdout, " \t\r\n");
    if (merge_base.len == 0) return error.NoMergeBase;

    const dropped = try proc.run(
        alloc,
        io,
        cwd,
        &.{ "git", "diff", "--diff-filter=D", "--name-only", merge_base, "HEAD" },
    );
    defer alloc.free(dropped.stdout);
    defer alloc.free(dropped.stderr);
    if (dropped.exit_code != 0) return error.DiffFailed;

    const upstream_has = try proc.run(
        alloc,
        io,
        cwd,
        &.{ "git", "diff", "--diff-filter=A", "--name-only", "HEAD", upstream_ref },
    );
    defer alloc.free(upstream_has.stdout);
    defer alloc.free(upstream_has.stderr);
    if (upstream_has.exit_code != 0) return error.DiffFailed;

    var out: std.ArrayList([]const u8) = .empty;
    errdefer {
        for (out.items) |item| alloc.free(item);
        out.deinit(alloc);
    }
    var lines = std.mem.splitScalar(u8, dropped.stdout, '\n');
    while (lines.next()) |raw| {
        const path = std.mem.trim(u8, raw, " \r");
        if (path.len == 0) continue;
        if (!isPresent(upstream_has.stdout, path)) continue;
        try out.append(alloc, try alloc.dupe(u8, path));
    }
    return out.toOwnedSlice(alloc);
}

/// Whether `path` appears as a whole line in a newline-separated listing.
fn isPresent(listing: []const u8, path: []const u8) bool {
    var lines = std.mem.splitScalar(u8, listing, '\n');
    while (lines.next()) |raw| {
        const candidate = std.mem.trim(u8, raw, " \r");
        if (candidate.len == 0) continue;
        if (std.mem.eql(u8, candidate, path)) return true;
    }
    return false;
}

/// The check could not run, so it says so instead of returning quietly.
///
/// `info` rather than `err`: a clone without the upstream remote is a normal
/// state, and failing CI over it would be wrong. But the run must not look
/// clean either — the whole point is that an unrun gate is not a passed gate.
fn reportSkipped(ctx: *check.Context, message: []const u8, detail: []const u8) !void {
    try ctx.report.add(.{
        .check = "upstream-drift",
        .severity = .info,
        .file = ".git",
        .message = message,
        .evidence = try std.fmt.allocPrint(
            ctx.alloc,
            "{s}; to enable this check run `git remote add upstream https://github.com/MoonshotAI/kimi-code.git && git fetch upstream`",
            .{detail},
        ),
    });
}

fn isAllowed(allow: []const u8, path: []const u8) bool {
    var lines = std.mem.splitScalar(u8, allow, '\n');
    while (lines.next()) |raw| {
        const entry = std.mem.trim(u8, raw, " \r\t");
        if (entry.len == 0 or entry[0] == '#') continue;
        if (std.mem.eql(u8, entry, path)) return true;
    }
    return false;
}

fn isExempt(path: []const u8) bool {
    for (EXEMPT_PREFIXES) |prefix| {
        if (std.mem.startsWith(u8, path, prefix)) return true;
    }
    return false;
}

const testing = std.testing;

test "isAllowed matches whole paths and skips comments and blanks" {
    const allow =
        \\# retired with the pnpm toolchain
        \\.npmrc
        \\pnpm-lock.yaml
        \\
        \\AGENTS.md
    ;
    try testing.expect(isAllowed(allow, ".npmrc"));
    try testing.expect(isAllowed(allow, "pnpm-lock.yaml"));
    try testing.expect(isAllowed(allow, "AGENTS.md"));
    try testing.expect(!isAllowed(allow, "packages/kosong/src/index.ts"));
    try testing.expect(!isAllowed(allow, "# retired with the pnpm toolchain"));
    try testing.expect(!isAllowed(allow, "npmrc"));
}

/// The comparison basis, exercised against a real git repository built in a
/// temp dir. This is the exact shape of the bug this file shipped with once:
/// `git diff <upstream-tip> HEAD` cannot tell "we deleted it" from "upstream
/// added it after the fork", so the base has to be the merge base.
///
/// Returns the relative paths `git diff --diff-filter=D <base> HEAD` reports,
/// where `base` follows the same rule `run` uses.
fn deletionsAgainstMergeBase(
    alloc: std.mem.Allocator,
    io: Io,
    cwd: Io.Dir,
    upstream_ref: []const u8,
) ![]const []const u8 {
    const base = try proc.run(alloc, io, cwd, &.{ "git", "merge-base", upstream_ref, "HEAD" });
    defer alloc.free(base.stdout);
    defer alloc.free(base.stderr);
    if (base.exit_code != 0) return error.NoMergeBase;

    const merge_base = std.mem.trim(u8, base.stdout, " \t\r\n");
    const diff = try proc.run(
        alloc,
        io,
        cwd,
        &.{ "git", "diff", "--diff-filter=D", "--name-only", merge_base, "HEAD" },
    );
    defer alloc.free(diff.stderr);
    if (diff.exit_code != 0) {
        alloc.free(diff.stdout);
        return error.DiffFailed;
    }

    var out: std.ArrayList([]const u8) = .empty;
    errdefer {
        for (out.items) |item| alloc.free(item);
        out.deinit(alloc);
        alloc.free(diff.stdout);
    }
    var lines = std.mem.splitScalar(u8, diff.stdout, '\n');
    while (lines.next()) |raw| {
        const path = std.mem.trim(u8, raw, " \r");
        if (path.len == 0) continue;
        try out.append(alloc, try alloc.dupe(u8, path));
    }
    alloc.free(diff.stdout);
    return out.toOwnedSlice(alloc);
}

fn freeDeletions(alloc: std.mem.Allocator, paths: []const []const u8) void {
    for (paths) |path| alloc.free(path);
    alloc.free(paths);
}

/// `git init` + a commit, with the identity baked into the repo so the test
/// does not depend on the machine's git config.
fn gitSetup(alloc: std.mem.Allocator, io: Io, dir: Io.Dir) !void {
    const steps = [_][]const []const u8{
        &.{ "git", "init", "-q", "-b", "main" },
        &.{ "git", "config", "user.email", "t@example.invalid" },
        &.{ "git", "config", "user.name", "t" },
    };
    for (steps) |argv| {
        const out = try proc.run(alloc, io, dir, argv);
        defer alloc.free(out.stdout);
        defer alloc.free(out.stderr);
        if (out.exit_code != 0) return error.GitFailed;
    }
}

fn gitCommitAll(alloc: std.mem.Allocator, io: Io, dir: Io.Dir, message: []const u8) !void {
    const add = try proc.run(alloc, io, dir, &.{ "git", "add", "-A" });
    defer alloc.free(add.stdout);
    defer alloc.free(add.stderr);
    if (add.exit_code != 0) return error.GitFailed;

    const commit = try proc.run(alloc, io, dir, &.{ "git", "commit", "-qm", message });
    defer alloc.free(commit.stdout);
    defer alloc.free(commit.stderr);
    if (commit.exit_code != 0) return error.GitFailed;
}

fn writeFileAt(io: Io, dir: Io.Dir, path: []const u8, contents: []const u8) !void {
    try Io.Dir.writeFile(dir, io, .{ .sub_path = path, .data = contents });
}

test "a file upstream ADDED after the fork is not reported as our deletion" {
    var tmp = testing.tmpDir(.{});
    defer tmp.cleanup();
    const alloc = testing.allocator;
    const io = testing.io;

    try gitSetup(alloc, io, tmp.dir);

    // Commit 1: the shared fork point.
    try writeFileAt(io, tmp.dir, "shared.txt", "shared\n");
    try gitCommitAll(alloc, io, tmp.dir, "fork point");

    // Commit 2: this branch does work and deletes nothing.
    try writeFileAt(io, tmp.dir, "ours.txt", "our work\n");
    try gitCommitAll(alloc, io, tmp.dir, "our change");
    const fork_tip = try proc.run(alloc, io, tmp.dir, &.{ "git", "rev-parse", "HEAD" });
    defer alloc.free(fork_tip.stdout);
    defer alloc.free(fork_tip.stderr);

    // Commit 3: upstream moves on independently and adds a brand-new file.
    const checkout_main = try proc.run(alloc, io, tmp.dir, &.{ "git", "checkout", "-q", "-b", "upstream-line", "main" });
    defer alloc.free(checkout_main.stdout);
    defer alloc.free(checkout_main.stderr);
    try writeFileAt(io, tmp.dir, "upstream-new.txt", "brand new upstream file\n");
    try gitCommitAll(alloc, io, tmp.dir, "upstream moves on");

    // Point `upstream/main` at the advanced commit, then come back to ours.
    const set_ref = try proc.run(alloc, io, tmp.dir, &.{ "git", "update-ref", "refs/remotes/upstream/main", "HEAD" });
    defer alloc.free(set_ref.stdout);
    defer alloc.free(set_ref.stderr);
    const back = try proc.run(alloc, io, tmp.dir, &.{ "git", "checkout", "-q", "main" });
    defer alloc.free(back.stdout);
    defer alloc.free(back.stderr);

    // The old, wrong basis: the upstream TIP. It reports upstream's own new
    // file, which this branch never touched.
    const tip_diff = try proc.run(
        alloc,
        io,
        tmp.dir,
        &.{ "git", "diff", "--diff-filter=D", "--name-only", "refs/remotes/upstream/main", "HEAD" },
    );
    defer alloc.free(tip_diff.stdout);
    defer alloc.free(tip_diff.stderr);
    try testing.expectEqualStrings("upstream-new.txt\n", tip_diff.stdout);

    // The fix: the merge base. Nothing was deleted on this branch.
    const deletions = try deletionsAgainstMergeBase(alloc, io, tmp.dir, "refs/remotes/upstream/main");
    defer freeDeletions(alloc, deletions);
    try testing.expectEqual(@as(usize, 0), deletions.len);
}

test "a file this branch deleted IS reported, so the fix does not go blind" {
    var tmp = testing.tmpDir(.{});
    defer tmp.cleanup();
    const alloc = testing.allocator;
    const io = testing.io;

    try gitSetup(alloc, io, tmp.dir);

    try writeFileAt(io, tmp.dir, "keep.txt", "keep\n");
    try writeFileAt(io, tmp.dir, "doomed.txt", "delete me\n");
    try gitCommitAll(alloc, io, tmp.dir, "fork point");
    const fork_point = try proc.run(alloc, io, tmp.dir, &.{ "git", "rev-parse", "HEAD" });
    defer alloc.free(fork_point.stdout);
    defer alloc.free(fork_point.stderr);

    // Upstream moves ahead so the merge base is strictly behind the tip —
    // which is the state that used to hide a real deletion.
    const branch = try proc.run(alloc, io, tmp.dir, &.{ "git", "checkout", "-q", "-b", "upstream-line" });
    defer alloc.free(branch.stdout);
    defer alloc.free(branch.stderr);
    try writeFileAt(io, tmp.dir, "upstream-only.txt", "upstream\n");
    try gitCommitAll(alloc, io, tmp.dir, "upstream work");
    const set_ref = try proc.run(alloc, io, tmp.dir, &.{ "git", "update-ref", "refs/remotes/upstream/main", "HEAD" });
    defer alloc.free(set_ref.stdout);
    defer alloc.free(set_ref.stderr);
    const back = try proc.run(alloc, io, tmp.dir, &.{ "git", "checkout", "-q", "main" });
    defer alloc.free(back.stdout);
    defer alloc.free(back.stderr);

    // Now this branch deletes a file it shared with upstream.
    const rm = try proc.run(alloc, io, tmp.dir, &.{ "git", "rm", "-q", "doomed.txt" });
    defer alloc.free(rm.stdout);
    defer alloc.free(rm.stderr);
    try gitCommitAll(alloc, io, tmp.dir, "drop doomed.txt");

    const deletions = try deletionsAgainstMergeBase(alloc, io, tmp.dir, "refs/remotes/upstream/main");
    defer freeDeletions(alloc, deletions);
    try testing.expectEqual(@as(usize, 1), deletions.len);
    try testing.expectEqualStrings("doomed.txt", deletions[0]);
}

// The exact shape this check shipped wrong twice: a path upstream moved is a
// rename there and a deletion here, so comparing the two deletion sets called
// a moved test drift. Upstream does not carry the old path any more, which is
// what the report claims it does.
test "a file upstream moved away is not drift, because upstream no longer carries that path" {
    var tmp = testing.tmpDir(.{});
    defer tmp.cleanup();
    const alloc = testing.allocator;
    const io = testing.io;

    try gitSetup(alloc, io, tmp.dir);

    try writeFileAt(io, tmp.dir, "moved.txt", "some test body that survives the move\n");
    try writeFileAt(io, tmp.dir, "keep.txt", "keep\n");
    try gitCommitAll(alloc, io, tmp.dir, "fork point");

    // Upstream moves the file somewhere else in the tree.
    const branch = try proc.run(alloc, io, tmp.dir, &.{ "git", "checkout", "-q", "-b", "upstream-line" });
    defer alloc.free(branch.stdout);
    defer alloc.free(branch.stderr);
    const mv = try proc.run(alloc, io, tmp.dir, &.{ "git", "mv", "moved.txt", "renamed.txt" });
    defer alloc.free(mv.stdout);
    defer alloc.free(mv.stderr);
    try gitCommitAll(alloc, io, tmp.dir, "upstream moves the file");
    const set_ref = try proc.run(alloc, io, tmp.dir, &.{ "git", "update-ref", "refs/remotes/upstream/main", "HEAD" });
    defer alloc.free(set_ref.stdout);
    defer alloc.free(set_ref.stderr);
    const back = try proc.run(alloc, io, tmp.dir, &.{ "git", "checkout", "-q", "main" });
    defer alloc.free(back.stdout);
    defer alloc.free(back.stderr);

    // This branch drops the same path without moving it.
    const rm = try proc.run(alloc, io, tmp.dir, &.{ "git", "rm", "-q", "moved.txt" });
    defer alloc.free(rm.stdout);
    defer alloc.free(rm.stderr);
    try gitCommitAll(alloc, io, tmp.dir, "drop moved.txt");

    // The deletion set still names it, which is the half that fooled the check.
    const deletions = try deletionsAgainstMergeBase(alloc, io, tmp.dir, "refs/remotes/upstream/main");
    defer freeDeletions(alloc, deletions);
    try testing.expectEqual(@as(usize, 1), deletions.len);
    try testing.expectEqualStrings("moved.txt", deletions[0]);

    // The question is whether upstream still carries the path, and it does not.
    const drift = try driftAgainstUpstream(alloc, io, tmp.dir, "refs/remotes/upstream/main");
    defer freeDeletions(alloc, drift);
    try testing.expectEqual(@as(usize, 0), drift.len);
}

test "a dropped file upstream still carries is drift, so the new half does not go blind" {
    var tmp = testing.tmpDir(.{});
    defer tmp.cleanup();
    const alloc = testing.allocator;
    const io = testing.io;

    try gitSetup(alloc, io, tmp.dir);

    try writeFileAt(io, tmp.dir, "doomed.txt", "delete me\n");
    try gitCommitAll(alloc, io, tmp.dir, "fork point");

    // Upstream keeps the file and works elsewhere.
    const branch = try proc.run(alloc, io, tmp.dir, &.{ "git", "checkout", "-q", "-b", "upstream-line" });
    defer alloc.free(branch.stdout);
    defer alloc.free(branch.stderr);
    try writeFileAt(io, tmp.dir, "upstream-only.txt", "upstream\n");
    try gitCommitAll(alloc, io, tmp.dir, "upstream work");
    const set_ref = try proc.run(alloc, io, tmp.dir, &.{ "git", "update-ref", "refs/remotes/upstream/main", "HEAD" });
    defer alloc.free(set_ref.stdout);
    defer alloc.free(set_ref.stderr);
    const back = try proc.run(alloc, io, tmp.dir, &.{ "git", "checkout", "-q", "main" });
    defer alloc.free(back.stdout);
    defer alloc.free(back.stderr);

    const rm = try proc.run(alloc, io, tmp.dir, &.{ "git", "rm", "-q", "doomed.txt" });
    defer alloc.free(rm.stdout);
    defer alloc.free(rm.stderr);
    try gitCommitAll(alloc, io, tmp.dir, "drop doomed.txt");

    const drift = try driftAgainstUpstream(alloc, io, tmp.dir, "refs/remotes/upstream/main");
    defer freeDeletions(alloc, drift);
    try testing.expectEqual(@as(usize, 1), drift.len);
    try testing.expectEqualStrings("doomed.txt", drift[0]);
}

test "no merge base is an error rather than a silent pass" {
    var tmp = testing.tmpDir(.{});
    defer tmp.cleanup();
    const alloc = testing.allocator;
    const io = testing.io;

    try gitSetup(alloc, io, tmp.dir);
    try writeFileAt(io, tmp.dir, "only.txt", "only\n");
    try gitCommitAll(alloc, io, tmp.dir, "one commit");

    // A ref that does not exist, as in a shallow CI checkout with no upstream.
    try testing.expectError(
        error.NoMergeBase,
        deletionsAgainstMergeBase(alloc, io, tmp.dir, "refs/remotes/upstream/main"),
    );
}

// The half the check could not see at all: a file upstream created after the
// fork point is never in the deletion set, because this branch never had it.
test "a file upstream added after the fork point that this branch never carried is reported" {
    var tmp = testing.tmpDir(.{});
    defer tmp.cleanup();
    const alloc = testing.allocator;
    const io = testing.io;

    try gitSetup(alloc, io, tmp.dir);
    try writeFileAt(io, tmp.dir, "shared.txt", "shared\n");
    try gitCommitAll(alloc, io, tmp.dir, "fork point");

    const branch = try proc.run(alloc, io, tmp.dir, &.{ "git", "checkout", "-q", "-b", "upstream-line" });
    defer alloc.free(branch.stdout);
    defer alloc.free(branch.stderr);
    try writeFileAt(io, tmp.dir, "upstream-new.txt", "brand new upstream file\n");
    try gitCommitAll(alloc, io, tmp.dir, "upstream adds a file");
    const set_ref = try proc.run(alloc, io, tmp.dir, &.{ "git", "update-ref", "refs/remotes/upstream/main", "HEAD" });
    defer alloc.free(set_ref.stdout);
    defer alloc.free(set_ref.stderr);
    const back = try proc.run(alloc, io, tmp.dir, &.{ "git", "checkout", "-q", "main" });
    defer alloc.free(back.stdout);
    defer alloc.free(back.stderr);

    // This branch does its own work and never touches the new path.
    try writeFileAt(io, tmp.dir, "ours.txt", "our work\n");
    try gitCommitAll(alloc, io, tmp.dir, "our change");

    // The deletion set is empty, which is exactly why the old check passed.
    const deletions = try deletionsAgainstMergeBase(alloc, io, tmp.dir, "refs/remotes/upstream/main");
    defer freeDeletions(alloc, deletions);
    try testing.expectEqual(@as(usize, 0), deletions.len);

    const additions = try additionsAgainstUpstream(alloc, io, tmp.dir, "refs/remotes/upstream/main");
    defer freeAdditions(alloc, additions);
    try testing.expectEqual(@as(usize, 1), additions.len);
    try testing.expectEqualStrings("upstream-new.txt", additions[0].path);
    try testing.expectEqual(false, additions[0].dropped);
}

// The same blind spot, one step further: this branch ported the file, then
// dropped it. The deletion set cannot see that either, because the path was
// never in the base tree, so the report has to say which of the two it is.
test "a file this branch carried and then dropped is reported as dropped" {
    var tmp = testing.tmpDir(.{});
    defer tmp.cleanup();
    const alloc = testing.allocator;
    const io = testing.io;

    try gitSetup(alloc, io, tmp.dir);
    try writeFileAt(io, tmp.dir, "shared.txt", "shared\n");
    try gitCommitAll(alloc, io, tmp.dir, "fork point");

    const branch = try proc.run(alloc, io, tmp.dir, &.{ "git", "checkout", "-q", "-b", "upstream-line" });
    defer alloc.free(branch.stdout);
    defer alloc.free(branch.stderr);
    try writeFileAt(io, tmp.dir, "ported.txt", "upstream version\n");
    try gitCommitAll(alloc, io, tmp.dir, "upstream adds a file");
    const set_ref = try proc.run(alloc, io, tmp.dir, &.{ "git", "update-ref", "refs/remotes/upstream/main", "HEAD" });
    defer alloc.free(set_ref.stdout);
    defer alloc.free(set_ref.stderr);
    const back = try proc.run(alloc, io, tmp.dir, &.{ "git", "checkout", "-q", "main" });
    defer alloc.free(back.stdout);
    defer alloc.free(back.stderr);

    // This branch ports the same path, then drops it.
    try writeFileAt(io, tmp.dir, "ported.txt", "our port\n");
    try gitCommitAll(alloc, io, tmp.dir, "port it");
    const rm = try proc.run(alloc, io, tmp.dir, &.{ "git", "rm", "-q", "ported.txt" });
    defer alloc.free(rm.stdout);
    defer alloc.free(rm.stderr);
    try gitCommitAll(alloc, io, tmp.dir, "drop it again");

    const deletions = try deletionsAgainstMergeBase(alloc, io, tmp.dir, "refs/remotes/upstream/main");
    defer freeDeletions(alloc, deletions);
    try testing.expectEqual(@as(usize, 0), deletions.len);

    const additions = try additionsAgainstUpstream(alloc, io, tmp.dir, "refs/remotes/upstream/main");
    defer freeAdditions(alloc, additions);
    try testing.expectEqual(@as(usize, 1), additions.len);
    try testing.expectEqualStrings("ported.txt", additions[0].path);
    try testing.expectEqual(true, additions[0].dropped);
}

// A path introduced only by a merge commit is invisible to a plain
// `git log --name-only`; the ever-carried set must still contain it, or a path
// the fork carried and dropped would read as never carried.
test "a path introduced only by a merge is reported as dropped, not never carried" {
    var tmp = testing.tmpDir(.{});
    defer tmp.cleanup();
    const alloc = testing.allocator;
    const io = testing.io;

    try gitSetup(alloc, io, tmp.dir);
    try writeFileAt(io, tmp.dir, "shared.txt", "shared\n");
    try gitCommitAll(alloc, io, tmp.dir, "fork point");

    // Upstream adds the path the fork will carry and drop inside merges.
    const upstream = try proc.run(alloc, io, tmp.dir, &.{ "git", "checkout", "-q", "-b", "upstream-line" });
    defer alloc.free(upstream.stdout);
    defer alloc.free(upstream.stderr);
    try writeFileAt(io, tmp.dir, "merge-born.txt", "upstream version\n");
    try gitCommitAll(alloc, io, tmp.dir, "upstream adds merge-born");
    const set_ref = try proc.run(alloc, io, tmp.dir, &.{ "git", "update-ref", "refs/remotes/upstream/main", "HEAD" });
    defer alloc.free(set_ref.stdout);
    defer alloc.free(set_ref.stderr);
    const back = try proc.run(alloc, io, tmp.dir, &.{ "git", "checkout", "-q", "main" });
    defer alloc.free(back.stdout);
    defer alloc.free(back.stderr);

    // First evil merge: the merge commit itself adds a path neither parent has.
    const side_a = try proc.run(alloc, io, tmp.dir, &.{ "git", "checkout", "-q", "-b", "side-a" });
    defer alloc.free(side_a.stdout);
    defer alloc.free(side_a.stderr);
    try writeFileAt(io, tmp.dir, "side-a.txt", "side a\n");
    try gitCommitAll(alloc, io, tmp.dir, "side a work");
    const back_a = try proc.run(alloc, io, tmp.dir, &.{ "git", "checkout", "-q", "main" });
    defer alloc.free(back_a.stdout);
    defer alloc.free(back_a.stderr);
    const merge_a = try proc.run(alloc, io, tmp.dir, &.{ "git", "merge", "--no-ff", "-qm", "merge side a", "side-a" });
    defer alloc.free(merge_a.stdout);
    defer alloc.free(merge_a.stderr);
    if (merge_a.exit_code != 0) return error.GitFailed;
    try writeFileAt(io, tmp.dir, "merge-born.txt", "our port\n");
    const add_a = try proc.run(alloc, io, tmp.dir, &.{ "git", "add", "-A" });
    defer alloc.free(add_a.stdout);
    defer alloc.free(add_a.stderr);
    const amend_a = try proc.run(alloc, io, tmp.dir, &.{ "git", "commit", "--amend", "--no-edit" });
    defer alloc.free(amend_a.stdout);
    defer alloc.free(amend_a.stderr);
    if (amend_a.exit_code != 0) return error.GitFailed;

    // Second evil merge: the merge commit itself removes the same path, so the
    // plain log lists it at neither point.
    const side_b = try proc.run(alloc, io, tmp.dir, &.{ "git", "checkout", "-q", "-b", "side-b" });
    defer alloc.free(side_b.stdout);
    defer alloc.free(side_b.stderr);
    try writeFileAt(io, tmp.dir, "side-b.txt", "side b\n");
    try gitCommitAll(alloc, io, tmp.dir, "side b work");
    const back_b = try proc.run(alloc, io, tmp.dir, &.{ "git", "checkout", "-q", "main" });
    defer alloc.free(back_b.stdout);
    defer alloc.free(back_b.stderr);
    const merge_b = try proc.run(alloc, io, tmp.dir, &.{ "git", "merge", "--no-ff", "-qm", "merge side b", "side-b" });
    defer alloc.free(merge_b.stdout);
    defer alloc.free(merge_b.stderr);
    if (merge_b.exit_code != 0) return error.GitFailed;
    const rm = try proc.run(alloc, io, tmp.dir, &.{ "git", "rm", "-q", "merge-born.txt" });
    defer alloc.free(rm.stdout);
    defer alloc.free(rm.stderr);
    const amend_b = try proc.run(alloc, io, tmp.dir, &.{ "git", "commit", "--amend", "--no-edit" });
    defer alloc.free(amend_b.stdout);
    defer alloc.free(amend_b.stderr);
    if (amend_b.exit_code != 0) return error.GitFailed;

    const additions = try additionsAgainstUpstream(alloc, io, tmp.dir, "refs/remotes/upstream/main");
    defer freeAdditions(alloc, additions);
    try testing.expectEqual(@as(usize, 1), additions.len);
    try testing.expectEqualStrings("merge-born.txt", additions[0].path);
    try testing.expectEqual(true, additions[0].dropped);
}

// A path both sides created is not a gap: this branch carries it, so there is
// nothing to port and nothing to report.
test "a file this branch added after the fork point is not an addition" {
    var tmp = testing.tmpDir(.{});
    defer tmp.cleanup();
    const alloc = testing.allocator;
    const io = testing.io;

    try gitSetup(alloc, io, tmp.dir);
    try writeFileAt(io, tmp.dir, "shared.txt", "shared\n");
    try gitCommitAll(alloc, io, tmp.dir, "fork point");

    const branch = try proc.run(alloc, io, tmp.dir, &.{ "git", "checkout", "-q", "-b", "upstream-line" });
    defer alloc.free(branch.stdout);
    defer alloc.free(branch.stderr);
    try writeFileAt(io, tmp.dir, "both.txt", "upstream version\n");
    try gitCommitAll(alloc, io, tmp.dir, "upstream adds a file");
    const set_ref = try proc.run(alloc, io, tmp.dir, &.{ "git", "update-ref", "refs/remotes/upstream/main", "HEAD" });
    defer alloc.free(set_ref.stdout);
    defer alloc.free(set_ref.stderr);
    const back = try proc.run(alloc, io, tmp.dir, &.{ "git", "checkout", "-q", "main" });
    defer alloc.free(back.stdout);
    defer alloc.free(back.stderr);

    try writeFileAt(io, tmp.dir, "both.txt", "our version\n");
    try gitCommitAll(alloc, io, tmp.dir, "our own version");

    const additions = try additionsAgainstUpstream(alloc, io, tmp.dir, "refs/remotes/upstream/main");
    defer freeAdditions(alloc, additions);
    try testing.expectEqual(@as(usize, 0), additions.len);
}

test "an upstream changeset is exempt, because upstream's release consumes it" {
    try testing.expect(isExempt(".changeset/some-upstream-change.md"));
    try testing.expect(!isExempt(".changesetx/nope.md"));
    try testing.expect(!isExempt("packages/core/src/loop/live.ts"));
}
