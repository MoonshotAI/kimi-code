import { Feature } from '#/features/feature';
import { registerFeature } from '#/features/featureRegistry';

import './configSection';
import { IAgentSpecRunService } from './run/specRun';
import { AgentSpecRunService } from './run/specRunService';
import { ISpecVerifierService } from './run/specVerifier';
import { SpecVerifierService } from './run/specVerifierService';
import './run/specVerifierProfile';
import './run/specWorkerProfile';
import { IAgentSpecService } from './spec';
import { AgentSpecService } from './specService';
import { IEnterSpecModeTool } from './tools/enter-spec-mode/enter-spec-mode';
import { EnterSpecModeTool } from './tools/enter-spec-mode/enterSpecModeTool';
import { IExitSpecModeTool } from './tools/exit-spec-mode/exit-spec-mode';
import { ExitSpecModeTool } from './tools/exit-spec-mode/exitSpecModeTool';
import {
  ISpecRequestInstallTool,
} from './tools/spec-request-install/spec-request-install';
import { SpecRequestInstallTool } from './tools/spec-request-install/specRequestInstallTool';
import { ISpecSubmitForReviewTool } from './tools/spec-submit-for-review/spec-submit-for-review';
import { SpecSubmitForReviewTool } from './tools/spec-submit-for-review/specSubmitForReviewTool';

export class SpecFeature extends Feature {
  static override readonly name = 'spec';

  constructor() {
    super();
    this.contributeAgentService(IAgentSpecService, AgentSpecService);
    this.contributeAgentService(IAgentSpecRunService, AgentSpecRunService);
    this.contributeAgentService(ISpecVerifierService, SpecVerifierService);
    this.contributeTool(IEnterSpecModeTool, EnterSpecModeTool, {
      name: 'EnterSpecMode',
      domain: 'spec',
    });
    this.contributeTool(IExitSpecModeTool, ExitSpecModeTool, {
      name: 'ExitSpecMode',
      domain: 'spec',
    });
    this.contributeTool(ISpecSubmitForReviewTool, SpecSubmitForReviewTool, {
      name: 'SpecSubmitForReview',
      domain: 'spec',
    });
    this.contributeTool(ISpecRequestInstallTool, SpecRequestInstallTool, {
      name: 'SpecRequestInstall',
      domain: 'spec',
    });
  }
}

registerFeature(SpecFeature);