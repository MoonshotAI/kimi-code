import { IAgentIdentity } from '#/features/agentProfile/identity/agentIdentity';
import { IBootstrapService } from '#/app/bootstrap/bootstrap';
import { IHostRequestHeaders } from '#/features/providerCatalog/catalog/model/host-request-headers';

export class HostRequestHeadersAdapter implements IHostRequestHeaders {
  readonly headers: Readonly<Record<string, string>>;

  constructor(
    @IBootstrapService bootstrap: IBootstrapService,
    @IAgentIdentity private readonly identity: IAgentIdentity,
  ) {
    this.headers = bootstrap.args.requestHeaders;
  }

  get thirdPartyHeaders(): Readonly<Record<string, string>> {
    const userAgent = this.identity.current().thirdPartyUserAgent;
    return userAgent === undefined ? {} : { 'User-Agent': userAgent };
  }

  get identitySlug(): string | undefined {
    return this.identity.current().slug;
  }
}

