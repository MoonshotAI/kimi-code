---
name: typescript-best-practices
description: TypeScript 最佳实践。阅读或修改任何 .ts 或 .tsx 文件时使用。
paths: ["**/*.ts", "**/*.tsx"]
disable-model-invocation: true
---

# TypeScript 最佳实践

先使用 **principle-type-system-discipline** 技能。

| 规则 | 说明 |
|------|---------|
| 可辨识联合 | 用 `kind` 字面量区分不同的变体，让不可能的状态无法表示。不要用一个有很多可选字段的对象。 |
| 给类型加 brand | 用 `& { readonly __brand: "X" }` 给基本类型加 brand，避免混用。只在边界校验一次。brand 要通过真正做检查的类型守卫得到（`input is AgentId`），不要用 `as`。 |
| 用结构排除非法值 | 设计类型的结构，让非法值无法构造出来。非空用 `[T, ...T[]]`，偶数长度用 `[T, T][]`，范围用 `start` 加 `duration`。不要靠运行时检查，也不要指望 TypeScript 支持 refinement types（精化类型）。 |
| 够用的最简单类型 | 只要对 `T[]` 的每个操作都有定义，就继续用 `T[]`。只有宽松的类型迫使你写 `!`、类型断言或“不应该发生”的 throw 时，才在那里换成 `NonEmpty<T>`。 |
| 用 `unknown`，不用 `any` | 外部数据的类型是 `unknown`。 |
| 优先用 schema，不手写类型守卫 | 手写逐个属性检查的类型守卫之前，先使用仓库里的运行时 schema 库，并从 schema 推导类型，例如 `z.infer`。 |
| 不用 `as` 断言 | 每个 `as` 都可能在运行时造成崩溃。只有校验之后才能断言。 |
| 收窄类型的优先顺序 | 按判别字段 switch > `in` 运算符 > `typeof`/`instanceof` > 自定义类型守卫 > `as`。 |
| 类型守卫 | 必须真的检查它声明的内容。检查内容和声明不符的类型守卫比 `as` 更糟，因为它的名字看起来很安全，会把 bug 藏起来。用 `isX` 或 `hasX` 命名。 |
| 处理所有情况 | 在 default 分支写 `const _exhaustive: never = x;`，这样新增变体时编译器会报错。 |
| 用 `satisfies`，不用 `as` | 它会检查值，同时不会放宽字面量类型。 |
| 在边界校验 | 在数据进入的地方解析，得到一个有名字的业务类型。`Record<string, unknown>`（不管怎样写）只能用到解析为止。内部代码信任类型。见 **principle-boundary-discipline** 技能。 |
| 从已有类型推导 | 声明新的 interface 之前，先考虑用 `Pick`/`Omit`/`Parameters`/`ReturnType`/`Awaited`/`typeof`。 |
| 用对象传参 | 传对象，不传多个按顺序排列的参数，这样一看就知道每个参数是什么。频繁执行的代码除外（每帧渲染、分词器、解析器）。 |
| 真实的测试 | 能运行的东西不要 mock。优先使用框架自带的测试工具，检查资源泄漏和释放，并在运行中的构建里验证 UI。只 mock 本地不能运行的东西。 |
| 结构化日志 | 优先使用结构化的日志，带上足够的信息，让人能根据一个 ID 来调试。交付的代码中不要有 `console.log`。 |

示例：`references/patterns.md`。
