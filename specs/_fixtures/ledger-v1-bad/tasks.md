### T1

- Covers: R1
- Verify: bun test test/a.test.ts
- Pass: the assertion passes
- Evidence: test/a.test.ts
- Report: verification.md § T1
- Depends: T2

### T2

- Covers: R1
- Verify: bun test test/b.test.ts
- Pass: the assertion passes
- Evidence: test/b.test.ts
- Report: verification.md § T2
- Depends: T1
