---
name: principle-type-system-discipline
description: "设计类型、评审函数签名，或用任何静态类型语言写代码时用。让非法状态无法表示，给含义不同的基本类型加 brand，在边界解析外部数据，处理所有变体，从权威的 schema 推导类型。"
disable-model-invocation: true
---

# 用类型防止错误

让编译器拒绝不可能的状态、混用的基本类型和没有处理的变体。

- **给含义不同的基本类型加 brand。** 如果两个参数的基本类型相同，但含义不同，就给它们各自的类型。只在创建时校验一次。
- **外部数据在解析之前没有类型。** JSON、RPC 数据、CLI 参数、配置、环境变量和数据库记录，都要在边界经过一个解析函数，由它返回有类型的模型。
- **从权威的 schema 得到类型。** 如果数据结构由一个 schema 文件定义，就从它推导类型，不要手写另一份。

TypeScript 的具体写法见 **typescript-best-practices** 技能。
