const std = @import("std");

/// Mask every byte outside a `<script>` block with a space, keeping line
/// breaks, so a Vue single-file component can be handed to the TypeScript
/// lexer.
///
/// The lexer is deliberately shallow and gives up on a file it cannot resolve.
/// Markup defeats it in one specific way: an HTML comment such as
/// `<!-- Status panel overlay (/status) -->` leaves `(` before a `/`, which is
/// regex position, and the "regex" never closes on its line — so the whole
/// component came back `reliable = false` and every lexer-based check skipped
/// it. A reference from `App.vue` was therefore invisible, and an export only
/// that file calls read as an orphan.
///
/// Byte offsets and line numbers are preserved, so a finding still points at
/// the line a human will open.
pub fn scriptOnly(alloc: std.mem.Allocator, source: []const u8) ![]u8 {
    const out = try alloc.dupe(u8, source);
    errdefer alloc.free(out);

    var masked = true;
    var i: usize = 0;
    while (i < source.len) {
        if (masked) {
            if (source[i] == '\n' or source[i] == '\r') {
                i += 1;
                continue;
            }
            if (std.mem.startsWith(u8, source[i..], "<script")) {
                const close = std.mem.indexOfScalarPos(u8, source, i, '>') orelse break;
                blank(out[i .. close + 1]);
                i = close + 1;
                masked = false;
                continue;
            }
            out[i] = ' ';
            i += 1;
            continue;
        }

        if (std.mem.startsWith(u8, source[i..], "</script")) {
            const close = std.mem.indexOfScalarPos(u8, source, i, '>') orelse source.len;
            const end = @min(close + 1, source.len);
            blank(out[i..end]);
            i = end;
            masked = true;
            continue;
        }
        i += 1;
    }
    return out;
}

fn blank(range: []u8) void {
    for (range) |*byte| byte.* = ' ';
}

const testing = std.testing;

test "scriptOnly keeps script code and blanks the template" {
    const alloc = testing.allocator;
    const src =
        \\<template>
        \\  <!-- Status panel (/status) -->
        \\  <div>{{ count }}</div>
        \\</template>
        \\<script setup lang="ts">
        \\const count = 1;
        \\</script>
        \\<style scoped>.a { color: red; }</style>
    ;
    const masked = try scriptOnly(alloc, src);
    defer alloc.free(masked);

    try testing.expectEqual(src.len, masked.len);
    try testing.expect(std.mem.indexOf(u8, masked, "const count = 1;") != null);
    try testing.expect(std.mem.indexOf(u8, masked, "Status panel") == null);
    try testing.expect(std.mem.indexOf(u8, masked, "color: red") == null);
    try testing.expect(std.mem.indexOf(u8, masked, "<script") == null);
    try testing.expect(std.mem.indexOf(u8, masked, "</script>") == null);
}

test "scriptOnly preserves line numbers" {
    const alloc = testing.allocator;
    const src = "<template>\n<div/>\n</template>\n<script>\nconst a = 1;\n</script>\n";
    const masked = try scriptOnly(alloc, src);
    defer alloc.free(masked);

    // The code line still sits on line 5 of the masked copy, so a finding
    // points at the line a human will open.
    const code_at = std.mem.indexOf(u8, masked, "const a = 1;").?;
    var code_line: usize = 1;
    for (masked[0..code_at]) |c| {
        if (c == '\n') code_line += 1;
    }
    try testing.expectEqual(@as(usize, 5), code_line);
}

test "scriptOnly keeps every script block of a component" {
    const alloc = testing.allocator;
    const src = "<script>export const a = 1;</script>\n<template><p/></template>\n<script setup>const b = 2;</script>";
    const masked = try scriptOnly(alloc, src);
    defer alloc.free(masked);

    try testing.expect(std.mem.indexOf(u8, masked, "export const a = 1;") != null);
    try testing.expect(std.mem.indexOf(u8, masked, "const b = 2;") != null);
    try testing.expect(std.mem.indexOf(u8, masked, "<p/>") == null);
}

test "scriptOnly leaves an unterminated script block readable to the end" {
    const alloc = testing.allocator;
    const src = "<template><p/></template>\n<script>\nconst a = 1;\n";
    const masked = try scriptOnly(alloc, src);
    defer alloc.free(masked);

    try testing.expect(std.mem.indexOf(u8, masked, "const a = 1;") != null);
    try testing.expect(std.mem.indexOf(u8, masked, "<p/>") == null);
}

test "a masked component lexes reliably where the raw one does not" {
    const alloc = testing.allocator;
    const lexer = @import("lexer.zig");
    const src =
        \\<template>
        \\  <!-- Status panel overlay (/status) — renders current client state -->
        \\</template>
        \\<script setup lang="ts">
        \\import { arm } from './lib/arm';
        \\arm();
        \\</script>
    ;

    const raw = try lexer.lex(alloc, src);
    defer lexer.deinit(alloc, raw);
    try testing.expect(!raw.reliable);

    const masked = try scriptOnly(alloc, src);
    defer alloc.free(masked);
    const lexed = try lexer.lex(alloc, masked);
    defer lexer.deinit(alloc, lexed);
    try testing.expect(lexed.reliable);

    var hits: usize = 0;
    for (lexed.tokens) |token| {
        if (lexed.isIdent(token, "arm")) hits += 1;
    }
    // The import binding and the call; `'./lib/arm'` is a string, not code.
    try testing.expectEqual(@as(usize, 2), hits);
}
