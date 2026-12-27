# TypeScript 写法示例

`SKILL.md` 中每条规则的代码示例。背后的原则适用于任何语言，见 **principle-type-system-discipline** 和 **principle-boundary-discipline** 技能。

## 给类型加 brand

给基本类型加 brand，避免混用。只在边界校验一次，后面的代码信任这个类型。

```ts
type AgentId = string & { readonly __brand: "AgentId" };

function isAgentId(input: string): input is AgentId {
  return isUUID(input);
}

function parseAgentId(input: string): AgentId {
  if (!isAgentId(input)) throw new Error(`Invalid agent id: ${input}`);
  return input;
}

function focusAgent(id: AgentId): void {
  /* input is trusted */
}
```

使用 `readonly __brand: 'X'` 这种写法，不要自己发明新的约定。

## 可辨识联合

用一个字面量字段区分不同的变体。每个变体都有这个字段，而且值各不相同，所以不可能的组合无法表示。

```ts
// Don't. Boolean + optionals lets contradictory states exist.
type DiffState = { loading: boolean; diff?: GitDiff; error?: string };

// Do. Only valid states exist.
type DiffState =
  | { kind: "loading" }
  | { kind: "ready"; diff: GitDiff }
  | { kind: "error"; error: string };
```

选定一个判别字段名（`kind`、`type` 或 `tag`），然后一直用它。

## 用结构排除非法值

用本来就合法的部分组成类型，不要先定义一个宽松的类型，再用运行时检查来限制它。

非空，用可变长度的元组表示：

```ts
type NonEmpty<T> = [T, ...T[]];

// Don't: T[] plus a length check every caller must repeat
function pickWinner(entries: string[]): string {
  if (entries.length === 0) throw new Error("no entries");
  return entries[Math.floor(Math.random() * entries.length)];
}

// Do: an empty value of the type can't exist
function pickWinner(entries: NonEmpty<string>): string {
  return entries[Math.floor(Math.random() * entries.length)];
}
```

如果拿到的是普通的 `T[]`，就用类型守卫收窄一次。之后，类型本身就包含了这个信息：

```ts
const isNonEmpty = <T>(arr: T[]): arr is NonEmpty<T> => arr.length > 0;
```

偶数长度，用成对的元素表示：

```ts
type Pairs<T> = [T, T][];
```

时间范围，用开始时间加时长表示：

```ts
// Don't: a comment holds the invariant
type TimeRange = { start: Date; end: Date }; // start <= end

// Do: a negative range can't be written; derive end when needed
type TimeRange = { start: Date; durationMs: number };
```

`durationMs` 用普通的 number 就可以。只有别人可能把其他数字误传到需要时长的地方时，才给它加 brand（见“给类型加 brand”），不要习惯性地加。选择一种让非法状态无法构造的表示方式，再在上面提供需要的读取方法（`pairs.flat()`、一个 `rangeEnd()` 辅助函数）。

## 够用的最简单类型

不要把所有类型都收紧。如果对 `T[]` 的每个操作都有定义，就继续用它：

```ts
const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0); // [] is 0, fine
```

如果宽松的类型迫使你在使用的地方写出不真实的代码，就收紧它。常见的迹象是 `!`、`arr[0] as T`，以及“不应该发生”的 throw：

```ts
// Don't: partiality smuggled past the compiler
function newestSession(sessions: Session[]): Session {
  return sessions.at(0)!;
}

// Do: strengthen the input; the assertion disappears
function newestSession(sessions: NonEmpty<Session>): Session {
  return sessions[0];
}
```

另一种对所有输入都有结果的写法，是把返回类型放宽成 `Session | undefined`。

## 用 `unknown`，不用 `any`

外部数据的类型始终是 `unknown`。使用之前先收窄。

```ts
// Don't
function handle(input: any) {
  return input.foo.bar;
}

// Do
function handle(input: unknown) {
  if (typeof input === "object" && input !== null && "foo" in input) {
    // narrowed; compiler verifies access
  }
}
```

外部数据的来源包括 RPC 数据、`JSON.parse`、`postMessage`、IPC、文件内容、环境变量和数据库结果。

## 优先用 schema，不手写类型守卫

为外部数据写逐个属性检查的类型守卫之前，先找仓库里的运行时 schema 库和已有的 schema。只用一个 schema 负责校验，并从它推导 TypeScript 类型。不要同时维护一个 schema、一个重复的 interface 和一个类型守卫，它们会变得不一致。

```ts
import { z } from "zod";

const UserSchema = z.object({
  id: z.string().uuid(),
  role: z.enum(["admin", "member"]),
});

type User = z.infer<typeof UserSchema>;

function parseUser(input: unknown): User {
  return UserSchema.parse(input);
}
```

如果失败是预期中的一种情况，就用 `safeParse`。如果仓库用的是其他 schema 库，就用它对应的类型推导工具。不要为了一个类型守卫就新增 schema 依赖。这条规则的意思是，优先使用代码库已经在用的 schema 工具。

## 不用 `as` 断言

每个 `as` 都可能在运行时造成崩溃。只有类型系统已经验证之后，才能断言。

```ts
import { z } from "zod";

// Don't
const user = data as User;

// Don't
function isUser(data: unknown): data is User {
  return typeof data === "object" && data !== null && "id" in data;
}

// Do
const userSchema = z.object({ id: z.string(), name: z.string() });
type User = z.infer<typeof userSchema>;

function parseUser(data: unknown): User {
  return userSchema.parse(data);
}
```

如果先有类型，就给校验器标注它要证明的类型。这样，如果校验器证明的内容比类型少，编译器就会报错。从下面的对象中删掉 `name`，这个赋值就不能通过编译。

```ts
type User = { id: string; name: string };

const userSchema: z.ZodType<User> = z.object({ id: z.string(), name: z.string() });
```

重构现有代码、去掉 `as` 时，先找出 TypeScript 为什么推导不出来：

- 缺少判别字段：加一个，改成可辨识联合。
- 来源类型太宽（例如 `Record<string, unknown>`）：收窄它。
- 边界没有类型：用负责这个结构的 schema 解析。只有还没有 schema 时才新增。
- 确实无法表达：用带 brand 的类型或 `satisfies`。

## 收窄类型的优先顺序

从最好的到最后才用的：

1. **按可辨识联合 switch 或 if。** 编译器会自动收窄。
2. **`in` 运算符。** `"key" in obj` 会收窄到包含这个键的变体。
3. **`typeof` / `instanceof`。** 用于基本类型和类的实例。
4. **自定义类型守卫。** 前面的方法不够时使用。
5. **`as` 断言。** 只在校验之后使用。

```ts
function area(s: Shape): number {
  if ("radius" in s) return Math.PI * s.radius ** 2; // narrowed to circle
  return s.width * s.height; // narrowed to rect
}
```

## 类型守卫

类型守卫必须真的检查它声明的内容。检查内容和声明不符的类型守卫比 `as` 更糟。

```ts
function isCircle(s: Shape): s is Shape & { kind: "circle" } {
  return s.kind === "circle";
}
```

可能的话，优先用判别字段来收窄。

## 处理所有情况

在 default 分支里，把判别字段赋给一个类型为 `never` 的局部变量。

```ts
// Value-returning switch
function area(s: Shape): number {
  switch (s.kind) {
    case "circle":
      return Math.PI * s.radius ** 2;
    case "rect":
      return s.width * s.height;
    default: {
      const _exhaustive: never = s;
      return _exhaustive;
    }
  }
}

// Void switch
function handle(s: Shape): void {
  switch (s.kind) {
    case "circle":
      drawCircle(s);
      break;
    case "rect":
      drawRect(s);
      break;
    default: {
      const _exhaustive: never = s;
      void _exhaustive;
    }
  }
}
```

有返回值的 switch 用 return 的写法，只执行语句的 switch 用 void 的写法。

## 用 `satisfies`，不用 `as`

`satisfies` 会检查值，同时不会放宽字面量类型。

```ts
// Don't. Widens, loses literal types.
const config = { theme: "dark", cols: 3 } as Config;

// Do. Validates AND preserves literal types.
const config = { theme: "dark", cols: 3 } satisfies Config;
// config.theme is "dark" (literal), not string
```

## 在边界校验

在数据进入的地方校验一次，内部代码信任类型。见 **principle-boundary-discipline** 技能。

- **传输格式**（proto、JSON-RPC）：解析时使用 `ignoreUnknownFields`，这样，向前兼容的改动不会让旧客户端出错。
- **持久保存的 JSON：** 数据带版本号，解析时用 try/catch 包起来。
- 不要在调用链的深处**重复校验**。

## 从 schema 推导类型

如果 `.proto`、OpenAPI 规范、GraphQL schema 或数据库迁移已经定义了一个结构，就从生成的类型推导，不要重复定义。

```ts
// Don't. Duplicate shape, drifts when the schema changes.
type CheckSummary = {
  totalCount: number;
  checks: { name: string; status: string }[];
};
function renderChecks(s: CheckSummary) {
  /* ... */
}

// Do. Derive from the generated schema type.
import type { ChecksMessage } from "<generated module>";
function renderChecks(s: Pick<ChecksMessage, "totalCount" | "checks">) {
  /* ... */
}
```

写新的 interface 之前，先考虑用 `Pick`、`Omit`、`Parameters`、`ReturnType`、`Awaited`、`typeof`。

## 用对象传参

```ts
// Don't. Swap two args, still compiles.
openFile(uri, {
  startLineNumber: 10,
  startColumn: 1,
  endLineNumber: 10,
  endColumn: 1,
});

// Do. Order-independent, self-documenting.
openFile({
  uri,
  selection: {
    startLineNumber: 10,
    startColumn: 1,
    endLineNumber: 10,
    endColumn: 1,
  },
});
```

频繁执行的代码除外：每帧渲染、分词器、解析器，以及任何在紧密循环中、内存分配成本很重要的代码。
