const std = @import("std");
const Io = std.Io;

const check = @import("../check.zig");
const fsutil = @import("../fsutil.zig");
const lexer = @import("../lexer.zig");
const paths = @import("../paths.zig");
const report = @import("../report.zig");
const ts_scan = @import("../ts_scan.zig");
const walk = @import("../walk.zig");

/// Exported functions that production code never references but a test does.
///
/// This is the shape of code kept alive only by its own test: the test passes,
/// so nothing looks wrong, while the shipped bundle carries a function no
/// caller reaches. A function referenced nowhere at all is a different (and
/// much noisier) question, and a function referenced by production code is
/// simply in use.
const BASELINE_PATH = "tools/review/orphan-exports-baseline.txt";

const ExportRec = struct {
    name: []const u8,
    file: []const u8,
    kind: []const u8,
    line: u32,
    callable: bool,
    /// How many times the name appears in its own file, declaration included.
    own_total: u32,
    /// How many of those are the `export` declaration itself. The rest are
    /// real references from the same file, and a function its own module calls
    /// is in use, not an orphan.
    own_decls: u32,
};

pub fn run(ctx: *check.Context) !void {
    const files = try walk.collectFiles(ctx.alloc, ctx.io, ctx.root_dir, .{
        .skip_dirs = &paths.SKIP_DIRS,
        .suffixes = &.{ ".ts", ".tsx", ".vue", ".js", ".mjs" },
    });
    defer walk.freeFiles(ctx.alloc, files);

    var prod: std.StringHashMap(u32) = .init(ctx.alloc);
    defer freeMap(ctx.alloc, &prod);
    var test_refs: std.StringHashMap(u32) = .init(ctx.alloc);
    defer freeMap(ctx.alloc, &test_refs);

    var exports: std.ArrayList(ExportRec) = .empty;
    defer exports.deinit(ctx.alloc);

    for (files) |rel| {
        if (!isTypeScriptSource(rel)) continue;

        const text = fsutil.readSourceAllocOrNull(ctx.alloc, ctx.io, ctx.root_dir, rel) orelse continue;
        defer ctx.alloc.free(text);

        const lexed = lexer.lex(ctx.alloc, text) catch continue;
        defer lexer.deinit(ctx.alloc, lexed);
        // A file the lexer could not resolve is skipped rather than guessed at.
        if (!lexed.reliable) continue;

        const is_test = isTestSource(rel);
        if (is_test) {
            try countIdentifiers(ctx.alloc, lexed, &test_refs);
            continue;
        }
        if (!isProductionSource(rel)) continue;

        var local: std.StringHashMap(u32) = .init(ctx.alloc);
        defer freeMap(ctx.alloc, &local);
        try countIdentifiers(ctx.alloc, lexed, &local);

        var it = local.iterator();
        while (it.next()) |entry| {
            const gop = try prod.getOrPut(entry.key_ptr.*);
            if (!gop.found_existing) {
                gop.key_ptr.* = try ctx.alloc.dupe(u8, entry.key_ptr.*);
                gop.value_ptr.* = 0;
            }
            gop.value_ptr.* += entry.value_ptr.*;
        }

        const found = try ts_scan.collectExports(ctx.alloc, lexed);
        defer ctx.alloc.free(found);

        // A name declared twice in one file (an overload pair, say) must not
        // have its second declaration counted as a use.
        var decls: std.StringHashMap(u32) = .init(ctx.alloc);
        defer decls.deinit();
        for (found) |e| {
            const gop = try decls.getOrPut(e.name);
            if (!gop.found_existing) gop.value_ptr.* = 0;
            gop.value_ptr.* += 1;
        }

        for (found) |e| {
            try exports.append(ctx.alloc, .{
                .name = try ctx.alloc.dupe(u8, e.name),
                .file = try ctx.alloc.dupe(u8, rel),
                .kind = e.kind,
                .line = e.line,
                .callable = e.callable,
                .own_total = local.get(e.name) orelse 0,
                .own_decls = decls.get(e.name) orelse 1,
            });
        }
    }

    var baseline = try check.Baseline.load(ctx.alloc, ctx.io, ctx.root_dir, BASELINE_PATH);
    defer baseline.deinit();

    try reportOrphans(ctx, exports.items, &prod, &test_refs, &baseline);
    try baseline.reportStale(ctx, "orphan-exports", BASELINE_PATH);
}

/// Add a finding for every orphan the ledger does not cover.
///
/// An entry is marked used only when it suppresses a finding here. Looking a
/// name up before deciding orphanhood marked every entry whose symbol is still
/// exported as used, so an entry that had stopped suppressing anything —
/// because production code started calling the symbol, or because the export
/// became a constant — was never reported stale and the ledger could rot
/// silently.
fn reportOrphans(
    ctx: *check.Context,
    exports: []const ExportRec,
    prod: *const std.StringHashMap(u32),
    test_refs: *const std.StringHashMap(u32),
    baseline: *check.Baseline,
) !void {
    for (exports) |e| {
        if (!isOrphan(e, prod, test_refs)) continue;
        if (baseline.get(e.name) != null) continue;

        try ctx.report.add(.{
            .check = "orphan-exports",
            .severity = .err,
            .file = e.file,
            .line = e.line,
            .message = try std.fmt.allocPrint(
                ctx.alloc,
                "exported {s} '{s}' is referenced only by its own test, never by production code",
                .{ e.kind, e.name },
            ),
            .evidence = try std.fmt.allocPrint(
                ctx.alloc,
                "add `{s}  {s}` to {s} if it is public API surface",
                .{ e.name, e.file, BASELINE_PATH },
            ),
        });
    }
}

/// A callable export that no production code reaches while a test does.
fn isOrphan(
    e: ExportRec,
    prod: *const std.StringHashMap(u32),
    test_refs: *const std.StringHashMap(u32),
) bool {
    // Only callable exports can be judged this way: a type or a constant is
    // used by being named, and naming it is already counted.
    if (!e.callable) return false;
    // Production code outside the defining file must not mention it...
    const prod_total = prod.get(e.name) orelse 0;
    if (prod_total -| e.own_total > 0) return false;
    // ...nor may the defining file itself call it...
    if (e.own_total -| e.own_decls > 0) return false;
    // ...while a test must, or it is simply unreferenced everywhere.
    return (test_refs.get(e.name) orelse 0) > 0;
}

fn freeMap(alloc: std.mem.Allocator, map: *std.StringHashMap(u32)) void {
    var it = map.keyIterator();
    while (it.next()) |k| alloc.free(k.*);
    map.deinit();
}

/// Every TypeScript file in a package or app, tests included. Narrowing this
/// to `/src/` would drop the package-root `test/` directories — `kosong/test`,
/// `klient/test` and friends — and with them every reference the tests make,
/// which is the whole signal this check runs on.
const isTypeScriptSource = paths.isTypeScriptSource;

const isTestSource = paths.isTestSource;

/// Only `src/` TypeScript counts, and tests never count: a symbol its own test
/// calls is still unused by the product.
const isProductionSource = paths.isProductionSource;

fn countIdentifiers(
    alloc: std.mem.Allocator,
    lexed: lexer.Lexed,
    into: *std.StringHashMap(u32),
) !void {
    for (lexed.tokens) |token| {
        if (token.kind != .ident) continue;
        const name = lexed.text(token);
        const gop = try into.getOrPut(name);
        if (!gop.found_existing) {
            gop.key_ptr.* = try alloc.dupe(u8, name);
            gop.value_ptr.* = 0;
        }
        gop.value_ptr.* += 1;
    }
}

const testing = std.testing;

test "isProductionSource keeps src TypeScript and drops tests and declarations" {
    try testing.expect(isProductionSource("packages/kosong/src/index.ts"));
    try testing.expect(isProductionSource("apps/kimi-code/src/main.tsx"));

    try testing.expect(!isProductionSource("packages/kosong/test/foo.ts"));
    try testing.expect(!isProductionSource("packages/kosong/src/foo.test.ts"));
    try testing.expect(!isProductionSource("packages/kosong/src/foo.spec.ts"));
    try testing.expect(!isProductionSource("packages/kosong/src/types.d.ts"));
    try testing.expect(!isProductionSource("scripts/thing.ts"));
    try testing.expect(!isProductionSource("packages/kosong/README.md"));
}

test "countIdentifiers counts every mention, not just calls" {
    const alloc = testing.allocator;
    const src =
        \\function declared() {}
        \\const a = declared();
        \\const ref = declared;
        \\export { declared };
    ;
    const lexed = try lexer.lex(alloc, src);
    defer lexer.deinit(alloc, lexed);

    var map: std.StringHashMap(u32) = .init(alloc);
    defer {
        var it = map.keyIterator();
        while (it.next()) |k| alloc.free(k.*);
        map.deinit();
    }
    try countIdentifiers(alloc, lexed, &map);

    // declaration + call + bare reference + re-export
    try testing.expectEqual(@as(u32, 4), map.get("declared").?);
}

fn exportRec(name: []const u8, callable: bool, own_total: u32, own_decls: u32) ExportRec {
    return .{
        .name = name,
        .file = "packages/x/src/thing.ts",
        .kind = if (callable) "function" else "const",
        .line = 1,
        .callable = callable,
        .own_total = own_total,
        .own_decls = own_decls,
    };
}

fn refMap(alloc: std.mem.Allocator, entries: []const [2][]const u8) std.StringHashMap(u32) {
    var map: std.StringHashMap(u32) = .init(alloc);
    for (entries) |entry| {
        const gop = map.getOrPut(entry[0]) catch unreachable;
        if (!gop.found_existing) gop.key_ptr.* = alloc.dupe(u8, entry[0]) catch unreachable;
        gop.value_ptr.* = std.fmt.parseInt(u32, entry[1], 10) catch unreachable;
    }
    return map;
}

test "isOrphan needs a callable export that only a test reaches" {
    const alloc = testing.allocator;
    var prod = refMap(alloc, &.{.{ "usedElsewhere", "2" }});
    defer freeMap(alloc, &prod);
    var tests = refMap(alloc, &.{ .{ "orphan", "1" }, .{ "usedElsewhere", "1" }, .{ "unreferenced", "0" } });
    defer freeMap(alloc, &tests);

    // Callable, mentioned once by its own declaration, reached by a test only.
    try testing.expect(isOrphan(exportRec("orphan", true, 1, 1), &prod, &tests));
    // Production code in another file mentions it.
    try testing.expect(!isOrphan(exportRec("usedElsewhere", true, 1, 1), &prod, &tests));
    // Its own module calls it.
    try testing.expect(!isOrphan(exportRec("orphan", true, 3, 1), &prod, &tests));
    // Nothing references it at all, which is a different question.
    try testing.expect(!isOrphan(exportRec("unreferenced", true, 1, 1), &prod, &tests));
    // A constant is used by being named.
    try testing.expect(!isOrphan(exportRec("orphan", false, 1, 1), &prod, &tests));
}

// The ledger must only be marked used where it suppresses a finding. Looking a
// name up before deciding orphanhood reported no stale entry at all, so an
// entry whose symbol production code had started to call kept passing.
test "reportOrphans marks a ledger entry used only when it suppresses a finding" {
    const alloc = testing.allocator;
    var arena = std.heap.ArenaAllocator.init(alloc);
    defer arena.deinit();
    var rep = report.Report.init(arena.allocator());
    defer rep.deinit();
    var ctx = check.Context{
        .alloc = arena.allocator(),
        .io = testing.io,
        .root_dir = Io.Dir.cwd(),
        .report = &rep,
    };

    var prod = refMap(alloc, &.{.{ "nowUsed", "2" }});
    defer freeMap(alloc, &prod);
    var tests = refMap(alloc, &.{ .{ "orphan", "1" }, .{ "nowUsed", "1" } });
    defer freeMap(alloc, &tests);

    var baseline = try check.Baseline.parse(alloc, "orphan  packages/x/src/thing.ts\nnowUsed  packages/x/src/thing.ts\n");
    defer baseline.deinit();

    const exports = [_]ExportRec{
        exportRec("orphan", true, 1, 1),
        exportRec("nowUsed", true, 1, 1),
    };
    try reportOrphans(&ctx, &exports, &prod, &tests, &baseline);
    try baseline.reportStale(&ctx, "orphan-exports", BASELINE_PATH);

    try testing.expectEqual(@as(usize, 1), rep.findings.items.len);
    try testing.expect(std.mem.indexOf(u8, rep.findings.items[0].message, "nowUsed") != null);
    try testing.expectEqual(report.Severity.info, rep.findings.items[0].severity);
}

test "reportOrphans reports an orphan the ledger does not list" {
    const alloc = testing.allocator;
    var arena = std.heap.ArenaAllocator.init(alloc);
    defer arena.deinit();
    var rep = report.Report.init(arena.allocator());
    defer rep.deinit();
    var ctx = check.Context{
        .alloc = arena.allocator(),
        .io = testing.io,
        .root_dir = Io.Dir.cwd(),
        .report = &rep,
    };

    var prod = refMap(alloc, &.{});
    defer freeMap(alloc, &prod);
    var tests = refMap(alloc, &.{.{ "orphan", "1" }});
    defer freeMap(alloc, &tests);

    var baseline = try check.Baseline.parse(alloc, "");
    defer baseline.deinit();

    const exports = [_]ExportRec{exportRec("orphan", true, 1, 1)};
    try reportOrphans(&ctx, &exports, &prod, &tests, &baseline);

    try testing.expectEqual(@as(usize, 1), rep.findings.items.len);
    try testing.expectEqual(report.Severity.err, rep.findings.items[0].severity);
    try testing.expect(std.mem.indexOf(u8, rep.findings.items[0].message, "orphan") != null);
}

