export type SnakeToCamel<S extends string> = S extends `${infer Head}_${infer Tail}`
  ? `${Head}${Tail extends `${infer First}${infer Rest}`
      ? `${Uppercase<First>}${SnakeToCamel<Rest>}`
      : SnakeToCamel<Tail>}`
  : S;

export type Camelize<T> = T extends readonly (infer U)[]
  ? Camelize<U>[]
  : T extends (...args: never[]) => unknown
    ? T
    : T extends object
      ? { [K in keyof T as K extends string ? SnakeToCamel<K> : K]: Camelize<T[K]> }
      : T;
