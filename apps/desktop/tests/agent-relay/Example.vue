<script setup lang="ts">
import { computed, provide, ref } from 'vue';
import ConversationPane from '../../src/renderer/components/chat/ConversationPane.vue';
import PanelTabBar from '../../src/renderer/components/panel/PanelTabBar.vue';
import AgentPanel from '../../src/renderer/features/chat/AgentPanel.vue';
import { panelApiKey, type PanelApi } from '../../src/renderer/client/panel';
import { AgentMessagesKey } from '../../src/renderer/features/chat/agentMessages';
import { ModelDisplayKey, SubagentEffortKey } from '../../src/renderer/client/contracts';
import { subagentEffortSuffix } from '../../src/renderer/core/lib';
import { sid, status, members, queued, running, feed, steer, steerQueued, enqueue, transcript } from './scenario';
provide(ModelDisplayKey, alias => alias ? 'Kimi K3.1' : undefined);
provide(SubagentEffortKey, effort => subagentEffortSuffix(effort));
const active=ref('');
const pane = ref<InstanceType<typeof ConversationPane>>();
function dispatch(payload: { text: string }, insert: boolean) {
  if (insert) steer(payload);
  else enqueue(payload);
  pane.value?.clearComposerAfterDispatch();
}
const member=computed(()=>members.get(active.value));
const tabs=computed(()=>member.value?[{type:'agent' as const,id:active.value,title:member.value.name,payload:{subagentId:active.value}}]:[]);
function openAgent(id:string) { if(members.has(id)) active.value=id; }
function close() { active.value=''; }
provide(panelApiKey, {openAgent, isVisible:()=>!!active.value, isExpanded:()=>false, activeTabType:()=>active.value?'agent':null, activeTabPurePreview:()=>false, pfcHost:()=>null, togglePanel:close, openFile(){}, openTurnDiff(){}, openDiff(){}, openBtw(){}, openTerm(){}} satisfies PanelApi);
provide(AgentMessagesKey,feed);
</script>
<template>
  <main class="example">
    <ConversationPane ref="pane" :session-id="sid" :supports-reply-feedback="false" :status="status" :queued="queued" :working="running" :right-panel-open="!!member" :conversation-width="member ? 760 : 1140" @steer="dispatch($event, true)" @submit="dispatch($event, false)" @steer-queued="steerQueued" />
    <aside v-if="member" class="example-detail">
      <PanelTabBar :tabs="tabs" :active-tab-id="active" :expanded="false" visible :can-expand="false" :can-open-diff="false" :can-open-files="false" :can-open-term="false" :can-open-browser="false" :can-fork-browser="false" :browser-states="{}" :can-open-btw="false" @hide="close" @close="close" />
      <AgentPanel :member="member" :turns="transcript(active)" running :loading="false" :load-error="false" :has-more="false" :loading-more="false" :load-more-error="false" />
    </aside>
  </main>
</template>
<style>
html, body, #app { height: 100%; margin: 0; overflow: hidden; }
</style>
<style scoped>
.example {--panel-head-h:48px; --panel-head-inset:calc((var(--panel-head-h) - var(--icon-button-sm)) / 2);display:flex; width:100%; height:100dvh; min-width:0; overflow:hidden; background:var(--color-bg);}
.example > .con { flex: 1; }
.example-detail {display:flex;flex-direction:column;flex:0 0 clamp(350px,35vw,490px);border-left:var(--p-hairline) solid var(--color-line);min-width:0;}
</style>
