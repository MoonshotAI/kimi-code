import { ref, type LiveRef } from '#/_base/di/instantiation';
import { ScopeActivation, registerScopedService } from '#/_base/di/scope';
import { Service } from '#/_base/di/service';
import { IAgentEnvironmentService } from '#/agent/environmentBinding/agentEnvironment';
import { IAgentPermissionModeService } from '#/agent/permissionMode/permissionMode';
import { IAgentPermissionRulesService } from '#/agent/permissionRules/permissionRules';
import type { ResolvedToolExecutionHookContext } from '#/agent/toolExecutor/toolHooks';
import { IBashParserService } from '#/app/bashParser/bashParser';
import { IBootstrapService } from '#/app/bootstrap/bootstrap';
import { IConfigService } from '#/app/config/config';
import { IManagedPolicyService } from '#/app/managedPolicy/managedPolicy';
import { LifecycleScope } from '#/app/scopes';
import { ISessionWorkspaceContext } from '#/session/workspaceContext/workspaceContext';
import { evaluateBashReadOnly } from './policies/bash-read-only';
import {
  analyzeDangerousCommand,
  commandGuardObligation,
  type DangerousVerdict,
} from './policies/dangerous-command-ask';
import { DEFAULT_APPROVE_TOOLS } from './policies/default-tool-approve';
import { evaluateGitControlPathGuard } from './policies/git-control-path-access-ask';
import { evaluateGitCwdWriteApprove } from './policies/git-cwd-write-approve';
import { evaluateManagedDomain } from './policies/managed-rule';
import {
  evaluationFromObligation,
  makeAskObligation,
  mergeAskObligation,
} from './policies/obligation';
import { evaluateSensitiveFileGuard } from './policies/sensitive-file-access-ask';
import { evaluateUserIntentDomain } from './policies/user-configured-rule';
import {
  IAgentPermissionPolicyService,
  type PermissionPolicyEvaluateOptions,
  type PermissionPolicyEvaluation,
} from './permissionPolicy';
import type {
  PermissionMode,
  PermissionPolicyAskObligation,
} from './types';

type StaticDomainDecision =
  | { readonly kind: 'approve'; readonly evaluation: PermissionPolicyEvaluation }
  | { readonly kind: 'ask'; readonly obligation: PermissionPolicyAskObligation };

export class AgentPermissionPolicyService
  extends Service
  implements IAgentPermissionPolicyService
{
  declare readonly _serviceBrand: undefined;

  constructor(
    @IAgentPermissionModeService private readonly modeService: IAgentPermissionModeService,
    @IAgentPermissionRulesService private readonly rulesService: IAgentPermissionRulesService,
    @IManagedPolicyService private readonly managedPolicy: IManagedPolicyService,
    @IBashParserService private readonly bashParser: IBashParserService,
    @IAgentEnvironmentService private readonly environment: IAgentEnvironmentService,
    @ISessionWorkspaceContext private readonly workspace: ISessionWorkspaceContext,
    @IConfigService private readonly configService: IConfigService,
    @ref(IBootstrapService) private readonly bootstrap: LiveRef<IBootstrapService>,
  ) {
    super();
  }

  async evaluate(
    context: ResolvedToolExecutionHookContext,
    options?: PermissionPolicyEvaluateOptions,
  ): Promise<PermissionPolicyEvaluation | undefined> {
    const currentMode = (): PermissionMode => options?.mode ?? this.modeService.mode;

    const managed = evaluateManagedDomain(context, this.managedPolicy?.managedRules ?? []);
    if (managed !== undefined) return managed;

    if (currentMode() === 'auto' && context.toolCall.name === 'AskUserQuestion') {
      return {
        policyName: 'auto-mode-ask-user-question-deny',
        result: {
          kind: 'deny',
          message:
            'AskUserQuestion is unavailable while auto mode is active. Decide autonomously instead of asking the user.',
        },
      };
    }

    const userIntent = evaluateUserIntentDomain(context, this.rulesService);
    if (userIntent?.kind === 'deny') return userIntent.evaluation;
    const userAsk = userIntent?.kind === 'ask' ? userIntent.obligation : undefined;

    let cachedCommandVerdict: DangerousVerdict | undefined | null = null;
    const getCommandVerdict = (): DangerousVerdict | undefined => {
      if (cachedCommandVerdict === null) {
        cachedCommandVerdict = analyzeDangerousCommand(context, this.bashParser, this.configService);
      }
      return cachedCommandVerdict;
    };

    let cachedPathGuard: Promise<PermissionPolicyAskObligation | undefined> | undefined;
    const getPathGuard = (): Promise<PermissionPolicyAskObligation | undefined> => {
      cachedPathGuard ??= this.evaluatePathGuardDomain(context);
      return cachedPathGuard;
    };

    const resolveManualObligation = async (): Promise<PermissionPolicyAskObligation | undefined> => {
      const manualCommand = commandGuardObligation(getCommandVerdict(), 'manual');
      if (manualCommand !== undefined) return mergeAskObligation(manualCommand, userAsk);
      if (userIntent?.kind === 'ask') return userIntent.obligation;
      if (userIntent?.kind === 'allow') return undefined;
      const pathGuard = await getPathGuard();
      if (pathGuard !== undefined) return pathGuard;
      const staticDecision = await this.evaluateStaticSafeDomain(context);
      return staticDecision.kind === 'ask' ? staticDecision.obligation : undefined;
    };

    const modeBeforeGuards = currentMode();
    const skipCommandGuard =
      this.bootstrap.current?.args.nonInteractive === true && options?.mode !== 'manual';
    if (!skipCommandGuard && modeBeforeGuards !== 'auto') {
      const activeCommand = commandGuardObligation(getCommandVerdict(), modeBeforeGuards);
      if (activeCommand !== undefined) {
        return evaluationFromObligation(mergeAskObligation(activeCommand, userAsk));
      }
    }

    if (modeBeforeGuards === 'auto') {
      return {
        policyName: 'auto-mode-approve',
        result: { kind: 'approve' },
        resolveAskObligation: resolveManualObligation,
      };
    }

    if (userIntent?.kind === 'ask') {
      return evaluationFromObligation(userIntent.obligation);
    }
    if (userIntent?.kind === 'allow') {
      return {
        ...userIntent.evaluation,
        resolveAskObligation: () => {
          const manualCommand = commandGuardObligation(getCommandVerdict(), 'manual');
          return Promise.resolve(
            manualCommand === undefined ? undefined : mergeAskObligation(manualCommand, userAsk),
          );
        },
      };
    }

    const pathGuard = await getPathGuard();
    if (pathGuard !== undefined) {
      return evaluationFromObligation(pathGuard);
    }

    if (currentMode() === 'yolo') {
      return {
        policyName: 'yolo-mode-approve',
        result: { kind: 'approve' },
        resolveAskObligation: resolveManualObligation,
      };
    }

    const staticDecision = await this.evaluateStaticSafeDomain(context);
    return staticDecision.kind === 'approve'
      ? staticDecision.evaluation
      : evaluationFromObligation(staticDecision.obligation);
  }

  private async evaluatePathGuardDomain(
    context: ResolvedToolExecutionHookContext,
  ): Promise<PermissionPolicyAskObligation | undefined> {
    const sensitiveFile = evaluateSensitiveFileGuard(context, this.configService);
    if (sensitiveFile !== undefined) return sensitiveFile;
    return evaluateGitControlPathGuard(context, this.environment, this.workspace, this.configService);
  }

  private async evaluateStaticSafeDomain(
    context: ResolvedToolExecutionHookContext,
  ): Promise<StaticDomainDecision> {
    if (DEFAULT_APPROVE_TOOLS.has(context.toolCall.name)) {
      return {
        kind: 'approve',
        evaluation: { policyName: 'default-tool-approve', result: { kind: 'approve' } },
      };
    }
    const gitCwdWrite = await evaluateGitCwdWriteApprove(context, this.environment, this.workspace);
    if (gitCwdWrite !== undefined) {
      return { kind: 'approve', evaluation: gitCwdWrite };
    }
    const bashReadOnly = await evaluateBashReadOnly(
      context,
      this.bashParser,
      this.environment,
      this.workspace,
    );
    if (bashReadOnly?.kind === 'approve') {
      return { kind: 'approve', evaluation: bashReadOnly.evaluation };
    }
    return {
      kind: 'ask',
      obligation: makeAskObligation('fallback-ask', 'fallback', {
        kind: 'ask',
        ...(bashReadOnly === undefined ? {} : { reason: bashReadOnly.reason }),
      }),
    };
  }
}

registerScopedService(
  LifecycleScope.Agent,
  IAgentPermissionPolicyService,
  AgentPermissionPolicyService,
  ScopeActivation.OnScopeCreated,
  'permissionPolicy',
);
