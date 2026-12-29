# 自定义组件最佳实践

本指南适用于基于 `@moonshot-ai/pi-tui/dom` 编写的所有自定义组件。专有术语见 [GLOSSARY.md](./GLOSSARY.md)。

## 1. 属性向下，事件向上

- 支持零参数构造 `new MyComponent()`。如需初始化语法糖，只收一个可选对象参数 `options: MyComponentOptions = {}`。
- `options` 中的每个字段都必须对应组件上的公开可读写属性，运行期随时修改属性都能更新界面。`options` 只放数据属性，不放 `style` 对象和回调函数。
- 向外通知一律调用 `this.dispatchEvent(event)`，由调用方通过 `addEventListener` 监听，不在类或 `options` 上定义 `onXxx` 回调属性。

## 2. 代码改属性不发事件

代码直接给 `value`、`checked`、`open` 等属性赋值时，只更新内部状态与视图，静默不派发事件。只有用户交互或显式的用户动作才派发事件，与浏览器原生 `<input>` 保持一致，避免外部状态回写时触发死循环。

## 3. 自定义事件不冒泡，避开原生冒泡名

- 自定义组件事件统一使用 `TuiCustomEvent` 派发，并在类内用 `declare readonly [eventMap]: MyComponentEventMap` 声明类型。
- 事件名采用全小写无组件名前缀形式，避开内部控件会冒泡的 `input`、`change`、`select`，例如使用 `valuechange`、`checkedchange`、`openchange`、`itemselect`。
- 允许外部拦截状态切换时设置 `cancelable: true`，将请求的新值放入 `detail`，仅在 `this.dispatchEvent(event)` 返回 `true` 时提交状态。

## 4. 外部副作用放进连接生命周期

- 组件自身与私有内部子节点的事件监听写在 `constructor()` 中。
- 挂到 `this.ownerDocument` 的监听、外部状态或主题订阅、计时器、`requestAnimationFrame` 和 `ResizeObserver`，一律在 `connectedCallback()` 中启动，在 `disconnectedCallback()` 中清理。事件监听配合 `AbortController` 的 `{ signal }` 一次注销。
- 组件被 `remove()` 后再次挂载回文档时必须能恢复工作。不暴露手写的 `dispose()` 或 `destroy()` 方法。

## 5. 原生组合与内聚无障碍

- 直接用原生节点和 `el.style` 组装界面。单一内容区容器直接复用 `append()` 接收子节点；多区域容器暴露元素属性，如 `card.header = node`，在 setter 内调用私有槽位容器的 `replaceChildren()`。
- 更新时只改已有节点的属性和文字，不要整棵重建，也不要先拿掉再放回，否则用户的选区和焦点会丢。把已有的子节点再传给 `replaceChildren()`，也算先拿掉再放回。文字变长时用 `append()` 只追加新的部分，给 `textContent` 赋值会让其中的选区消失。
- 一个类要么是 DOM 元素，要么是旧的 `Component`，不要两种都做。
- 可交互组件在内部完整处理自身的 `focusable`、`tabbable`、键盘激活与 `disabled` 拦截，不要求调用方在外部补绑基础键盘交互。

## 标准骨架

```ts
import {
  Box,
  TextBlock,
  TuiCustomEvent,
  eventMap,
  type ElementEventMap,
} from '@moonshot-ai/pi-tui/dom';

export interface ToggleOptions {
  label?: string;
  pressed?: boolean;
  disabled?: boolean;
}

export interface ToggleEventMap extends ElementEventMap {
  pressedchange: TuiCustomEvent<{ readonly value: boolean }>;
}

export class Toggle extends Box {
  declare readonly [eventMap]: ToggleEventMap;

  readonly #labelNode = new TextBlock();
  #pressed = false;
  #disabled = false;
  #abort: AbortController | null = null;

  constructor(options: ToggleOptions = {}) {
    super();

    this.style.flexDirection = 'row';
    this.style.paddingLeft = 1;
    this.style.paddingRight = 1;
    this.append(this.#labelNode);

    this.addEventListener('click', () => {
      this.#activate();
    });

    this.addEventListener('keydown', (event) => {
      if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault();
        this.#activate();
      }
    });

    this.label = options.label ?? '';
    this.pressed = options.pressed ?? false;
    this.disabled = options.disabled ?? false;
  }

  override connectedCallback(): void {
    this.#abort = new AbortController();
    // 跨出自身子树的监听、订阅、计时器统一放这里，传入 this.#abort.signal
  }

  override disconnectedCallback(): void {
    this.#abort?.abort();
    this.#abort = null;
  }

  get label(): string {
    return this.#labelNode.textContent;
  }

  set label(value: string) {
    this.#labelNode.textContent = value;
  }

  get pressed(): boolean {
    return this.#pressed;
  }

  set pressed(value: boolean) {
    this.#pressed = value;
  }

  get disabled(): boolean {
    return this.#disabled;
  }

  set disabled(value: boolean) {
    this.#disabled = value;
    this.focusable = !value;
  }

  #activate(): void {
    if (this.#disabled) {
      return;
    }

    const next = !this.#pressed;
    const event = new TuiCustomEvent('pressedchange', {
      detail: { value: next },
      cancelable: true,
    });

    if (this.dispatchEvent(event)) {
      this.pressed = next;
    }
  }
}
```
