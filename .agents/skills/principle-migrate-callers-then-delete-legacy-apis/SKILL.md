---
name: principle-migrate-callers-then-delete-legacy-apis
description: "新增了内部 API，但旧接口还有人调用时用。在同一轮改动中迁移调用方并删除旧 API，不要保留兼容层。"
disable-model-invocation: true
---

# 迁移调用方，然后删除旧接口

- 更新测试，让它们检查新的契约。如果一个测试只保护重构之前的实现细节，就删除它

**适用条件：**
- 没有外部用户依赖向后兼容
- 项目可以接受一次协调好的破坏性改动
- 新 API 属于一次简化或重构工作
