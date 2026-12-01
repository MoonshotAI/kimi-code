const std = @import("std");
const Io = std.Io;
const vue = @import("vue.zig");

/// Read a whole file into memory, relative to `dir`. Caller owns the slice.
///
/// `Io.Dir.readFile` cannot tell "the file exactly filled the buffer" from
/// "the buffer was too small", so the size is taken from `stat` first and the
/// buffer is one byte larger than the file.
pub fn readFileAlloc(
    alloc: std.mem.Allocator,
    io: Io,
    dir: Io.Dir,
    path: []const u8,
) ![]u8 {
    const st = try Io.Dir.statFile(dir, io, path, .{});
    const size: usize = @intCast(st.size);
    const buf = try alloc.alloc(u8, size + 1);
    errdefer alloc.free(buf);
    const used = try Io.Dir.readFile(dir, io, path, buf);
    // `readFile` hands back a sub-slice of `buf`, and a slice cannot be freed
    // against a larger allocation. Shrink to what was actually read.
    return try alloc.realloc(buf, used.len);
}

/// Read a file, returning null when it does not exist or cannot be read.
/// Used for optional inputs (README, hook files) where absence is normal.
pub fn readFileAllocOrNull(
    alloc: std.mem.Allocator,
    io: Io,
    dir: Io.Dir,
    path: []const u8,
) ?[]u8 {
    return readFileAlloc(alloc, io, dir, path) catch null;
}

/// Read a source file the lexer-based checks will scan. Caller owns the slice.
///
/// A `.vue` single-file component comes back with every byte outside its
/// `<script>` blocks replaced by a space, because the TypeScript lexer cannot
/// read markup: one HTML comment such as `<!-- Status panel (/status) -->` was
/// enough to mark a whole component unreliable, and every check that reads it
/// then skipped the file — so a reference from a component was invisible and an
/// export only a component calls read as an orphan.
pub fn readSourceAllocOrNull(
    alloc: std.mem.Allocator,
    io: Io,
    dir: Io.Dir,
    path: []const u8,
) ?[]u8 {
    const text = readFileAllocOrNull(alloc, io, dir, path) orelse return null;
    if (!std.mem.endsWith(u8, path, ".vue")) return text;
    defer alloc.free(text);
    return vue.scriptOnly(alloc, text) catch null;
}

test "readFileAlloc reads this source file" {
    const alloc = std.testing.allocator;
    const dir = try Io.Dir.openDir(Io.Dir.cwd(), std.testing.io, "src", .{});
    defer Io.Dir.close(dir, std.testing.io);

    const data = try readFileAlloc(alloc, std.testing.io, dir, "fsutil.zig");
    defer alloc.free(data);
    try std.testing.expect(std.mem.indexOf(u8, data, "readFileAlloc") != null);
}

test "readFileAllocOrNull returns null for a missing file" {
    const alloc = std.testing.allocator;
    const dir = Io.Dir.cwd();
    try std.testing.expect(readFileAllocOrNull(alloc, std.testing.io, dir, "no/such/file.xyz") == null);
}

test "readSourceAllocOrNull masks a component and passes other sources through" {
    const alloc = std.testing.allocator;
    const dir = Io.Dir.cwd();

    const component = try writeScratch(alloc, "probe.vue", "<template><!-- (/status) --></template>\n<script>\nconst a = 1;\n</script>\n");
    defer alloc.free(component);
    defer Io.Dir.deleteFile(dir, std.testing.io, component) catch {};
    const masked = readSourceAllocOrNull(alloc, std.testing.io, dir, component).?;
    defer alloc.free(masked);
    try std.testing.expect(std.mem.indexOf(u8, masked, "const a = 1;") != null);
    try std.testing.expect(std.mem.indexOf(u8, masked, "status") == null);

    const plain = try writeScratch(alloc, "probe.ts", "const a = 1;\n");
    defer alloc.free(plain);
    defer Io.Dir.deleteFile(dir, std.testing.io, plain) catch {};
    const text = readSourceAllocOrNull(alloc, std.testing.io, dir, plain).?;
    defer alloc.free(text);
    try std.testing.expectEqualStrings("const a = 1;\n", text);
}

test "readSourceAllocOrNull returns null for a missing file" {
    const alloc = std.testing.allocator;
    const dir = Io.Dir.cwd();
    try std.testing.expect(readSourceAllocOrNull(alloc, std.testing.io, dir, "no/such/file.vue") == null);
}

/// Write `content` to a scratch file under `.tmp` and return its path.
fn writeScratch(alloc: std.mem.Allocator, name: []const u8, content: []const u8) ![]u8 {
    const dir_path = ".tmp";
    Io.Dir.createDirPath(Io.Dir.cwd(), std.testing.io, dir_path) catch {};
    const path = try std.fmt.allocPrint(alloc, "{s}/review-fsutil-{s}", .{ dir_path, name });
    errdefer alloc.free(path);
    try Io.Dir.writeFile(Io.Dir.cwd(), std.testing.io, .{ .sub_path = path, .data = content });
    return path;
}
