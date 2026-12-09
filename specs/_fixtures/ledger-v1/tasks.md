### T1

- Covers: R1
- Verify: bun test test/a.test.ts
- Pass: the assertion passes
- Evidence: test/a.test.ts
- Report: verification.md § T1
- Target-Files: src/a.ts
- Target-Tests: test/a.test.ts
- Test-Command: bun test test/a.test.ts
- Data-Flow: input -> output
- Target-Symbol: a
- State-Transitions: PENDING -> DONE
- Edge-Cases: empty input, invalid input
- Depends: none
