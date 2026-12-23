# GLOSSARY.md 格式

## 结构

```md
# {Context Name}

{One or two sentence description of what this context is and why it exists.}

## Language

**Order**:
{A one or two sentence description of the term}
_Avoid_: Purchase, transaction

**Invoice**:
A request for payment for an **Order**, sent to its **Customer** after delivery.
_Avoid_: Bill, payment request

**Customer**:
A person or organization that places an **Order**.
_Avoid_: Client, buyer, account
```

## 规则

- **做出选择。** 如果同一个概念有好几个词，选出最好的一个，把其他的写在 `_Avoid_` 下面。
- **定义要简短。** 最多一两句话。写它*是什么*，不写它做什么。
- **定义中提到的其他术语用粗体。** 如果一个定义提到另一个术语，就写成 `**Order**`，并用所在的句子说明两者的关系。
- **只写这个项目特有的术语。** 通用的编程概念（超时、错误类型、工具函数的写法）不要写进来，即使项目大量使用它们。添加一个术语之前，先问：这个概念是这个上下文特有的，还是通用的编程概念？只有前者可以写。
- **自然形成分组时，用小标题分组。** 如果所有术语都属于同一个领域，直接列出来就可以。

## 单个和多个上下文的仓库

**单个上下文（大多数仓库）：** 仓库根目录有一个 `GLOSSARY.md`。

**多个上下文：** 仓库根目录的 `GLOSSARY-MAP.md` 列出每个上下文、它们的位置，以及它们之间的关系：

```md
# Glossary Map

## Contexts

- [Ordering](./src/ordering/GLOSSARY.md): receives and tracks customer orders
- [Billing](./src/billing/GLOSSARY.md): generates invoices and processes payments
- [Fulfillment](./src/fulfillment/GLOSSARY.md): manages warehouse picking and shipping

## Relationships

- **Ordering → Fulfillment**: Ordering emits `OrderPlaced` events; Fulfillment consumes them to start picking
- **Fulfillment → Billing**: Fulfillment emits `ShipmentDispatched` events; Billing consumes them to generate invoices
- **Ordering ↔ Billing**: Shared types for `CustomerId` and `Money`
```

技能会判断使用哪种结构：

- 如果有 `GLOSSARY-MAP.md`，就读它来找到各个上下文
- 如果只有根目录的 `GLOSSARY.md`，就是单个上下文
- 如果都没有，就在确定第一个术语时创建根目录的 `GLOSSARY.md`

有多个上下文时，判断当前的话题属于哪一个。不清楚时，问用户。
