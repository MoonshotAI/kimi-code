---
name: domain-modeling
description: 建立并完善项目的领域模型。讨论代码库中的术语、编写或修改 GLOSSARY.md，或者记录或修改 ADR 时使用。
---

# 领域建模

设计的同时，主动建立并完善项目的领域模型。这里说的是*主动*的工作：质疑术语，设想边界情况，并在术语和决定确定下来的时候，马上写进术语表和文档。（如果只是*阅读* `GLOSSARY.md` 来了解用词，不需要这个技能，任何技能用一行话就能做到。这个技能用于修改模型，不是只使用它。）

## 文件结构

大多数仓库只有一个 DDD 意义上的[限界上下文](https://martinfowler.com/bliki/BoundedContext.html)：

```
/
├── GLOSSARY.md
├── docs/
│   └── adr/
│       ├── 0001-event-sourced-orders.md
│       └── 0002-postgres-for-write-model.md
└── src/
```

如果根目录有 `GLOSSARY-MAP.md`，说明仓库有多个上下文。它写明每个上下文在哪里：

```
/
├── GLOSSARY-MAP.md
├── docs/
│   └── adr/                          ← system-wide decisions
├── src/
│   ├── ordering/
│   │   ├── GLOSSARY.md
│   │   └── docs/adr/                 ← context-specific decisions
│   └── billing/
│       ├── GLOSSARY.md
│       └── docs/adr/
```

需要时再创建文件：有内容可写时才创建。如果没有 `GLOSSARY.md`，就在确定第一个术语时创建。如果没有 `docs/adr/`，就在需要第一份 ADR 时创建。

## 讨论过程中

### 对照术语表质疑

如果用户使用的词和 `GLOSSARY.md` 中已有的说法冲突，马上指出来。“术语表里，‘取消’的定义是 X，但你说的好像是 Y。应该是哪一个？”

### 让模糊的说法变准确

如果用户用的词很模糊，或者有好几种意思，就建议一个准确的标准术语。“你说的‘账户’是指 Customer 还是 User？这是两个不同的东西。”

### 讨论具体场景

讨论领域中的关系时，用具体的场景来检验。设想一些边界情况，让用户说清楚概念之间的界限。

### 和代码对照

用户说明某件事怎样工作时，检查代码是不是这样。如果发现矛盾，就指出来：“代码会取消整个 Order，但你刚才说可以取消一部分。哪个是对的？”

### 随时更新 GLOSSARY.md

一个术语确定之后，马上更新 `GLOSSARY.md`。不要攒到一起再写，确定一个就写一个。格式见 [GLOSSARY-FORMAT.md](./GLOSSARY-FORMAT.md)。

`GLOSSARY.md` 中不要有任何实现细节。不要把它当成需求文档、草稿，或记录实现决定的地方。它只是一份术语表。

### 只在必要时建议写 ADR

只有下面三个条件都满足时，才建议写 ADR：

1. **很难撤销**：以后改变主意的代价很大
2. **不了解背景的人会觉得奇怪**：以后的读者会问“他们为什么这样做？”
3. **经过了真正的取舍**：确实有其他选择，而你因为具体的原因选了其中一个

只要缺少一个条件，就不写 ADR。格式见 [ADR-FORMAT.md](./ADR-FORMAT.md)。
