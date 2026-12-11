import { registerFlagDefinition } from "#/app/flag/flagRegistry";

registerFlagDefinition({
  id: "securities_workspace",
  title: "证券办公",
  description: "启用研序新建聊天页、证券插件目录和岗位业务技能。",
  env: "KIMI_CODE_EXPERIMENTAL_SECURITIES_WORKSPACE",
  stages: { desktop: "experimental", web: "experimental" },
  effectTiming: "immediate",
});
