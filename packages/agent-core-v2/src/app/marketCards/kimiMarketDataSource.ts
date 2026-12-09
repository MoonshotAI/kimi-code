import { createHash } from 'node:crypto';
import { mkdtemp, readdir, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ScopeActivation, registerScopedService } from '#/_base/di/scope';
import { IPluginService } from '#/app/plugin/plugin';
import { LifecycleScope } from '#/app/scopes';
import { IHostClock } from '#/os/interface/hostClock';
import { IProjectInstanceManager } from '#/project/projectInstance/projectInstanceManager';
import { captureMarketOutput, KimiDatasourceConnection, MarketDataError, MarketSourceError, type DatasourceToolLease } from './kimiDatasource';
import type { CreateMarketCardInput, MarketAdjustment, MarketQuoteCandidate, MarketSecurityBinding, MarketSourceResponse } from './marketCard';
import { parseMarketCsv } from './marketCardCsv';
import { marketQueryDate, validMarketDate, validateMarketQuote } from './marketCardData';
import { IMarketDataSource, type MarketDataSource } from './marketCardService';
import { verifyYahooMarketClose } from './yahooMarketClose';

const dataSourceName = 'stock_finance_data';
const adapterVersion = 'stock-finance-daily-v1';
const marketTimezone = 'America/New_York';
const adjustments = { unadjusted: 'none', forward: 'forward', backward: 'backward' } as const;
const metadataFields = ['thscode', 'stock_code', 'listed_mkt', 'security_type', 'listed_status'] as const;
const quoteFields = ['thscode', 'time', 'close', 'currency'] as const;

function records<Field extends string>(bytes: Uint8Array, required: readonly Field[]): Record<Field, string>[] {
  let rows: readonly (readonly string[])[];
  try {
    rows = parseMarketCsv(bytes);
  } catch {
    throw new MarketDataError('Datasource returned an invalid market CSV');
  }
  const header = rows[0];
  if (!header) return [];
  if (new Set(header).size !== header.length || required.some((field) => !header.includes(field))) {
    throw new MarketDataError('Datasource market CSV has missing or duplicate columns');
  }
  return rows.slice(1).map((row) => Object.fromEntries(required.map((field) => [field, row[header.indexOf(field)]!])) as Record<Field, string>);
}

function bindingFor(securityCode: string, symbol: string, adjustment: MarketAdjustment): MarketSecurityBinding {
  return {
    securityCode, marketTimezone, currency: 'USD', unit: 'share', adjustment,
    adapterId: `${adapterVersion}:NASDAQ:${symbol}`, dataSourceName, actualSource: dataSourceName,
  };
}

function quoteCandidates(rawCsv: Uint8Array, adjustment: MarketAdjustment): MarketQuoteCandidate[] {
  return records(rawCsv, quoteFields).map((row) => ({
    securityCode: row.thscode,
    tradeDate: /^\d{8}$/u.test(row.time ?? '') ? `${row.time!.slice(0, 4)}-${row.time!.slice(4, 6)}-${row.time!.slice(6, 8)}` : row.time,
    close: row.close,
    currency: row.currency,
    unit: 'share', adjustment, actualSource: dataSourceName, finalized: true,
    evidence: {
      securityCode: { kind: 'record', reference: 'raw.csv:thscode and response.metadata.record.thscode' },
      tradeDate: { kind: 'record', reference: 'raw.csv:time' },
      close: { kind: 'record', reference: 'raw.csv:close' },
      currency: { kind: 'record', reference: 'raw.csv:currency' },
      unit: { kind: 'verified-contract', reference: 'response.contract: Nasdaq ordinary equity daily price per share' },
      adjustment: { kind: 'verified-contract', reference: 'response.price.parameters.adjust' },
      actualSource: { kind: 'record', reference: 'response.price.dataSourceName' },
      finalized: { kind: 'verified-contract', reference: 'response.finalization' },
    },
  }));
}

export class KimiMarketDataSource implements MarketDataSource {
  private readonly connection: KimiDatasourceConnection;

  constructor(
    @IPluginService plugins: IPluginService,
    @IProjectInstanceManager instances: IProjectInstanceManager,
    @IHostClock private readonly clock: IHostClock,
  ) {
    this.connection = new KimiDatasourceConnection(plugins, instances);
  }

  private async callCsv(lease: DatasourceToolLease, apiName: string, parameters: Record<string, string>, outputDir: string) {
    const output = await captureMarketOutput(outputDir);
    const response = await lease.call({
      data_source_name: dataSourceName, api_name: apiName, params: { ...parameters, format: 'json', file_path: output.requestedPath },
    });
    lease.signal.throwIfAborted();
    const rawCsv = await output.read();
    lease.signal.throwIfAborted();
    return {
      rawCsv,
      evidence: {
        dataSourceName, apiName, parameters: { ...parameters, format: 'json' },
        csvSha256: createHash('sha256').update(rawCsv).digest('hex'),
        responseSha256: createHash('sha256').update(response.text).digest('hex'),
        pluginToolCallId: response.pluginToolCallId, providerRequestId: response.providerRequestId,
      },
    };
  }

  private async temporaryCsv(lease: DatasourceToolLease, apiName: string, parameters: Record<string, string>) {
    lease.signal.throwIfAborted();
    const dir = await mkdtemp(join(await realpath(tmpdir()), 'kimi-market-'));
    try {
      return await this.callCsv(lease, apiName, parameters, dir);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }

  private async metadata(lease: DatasourceToolLease, securityCode: string) {
    if (!/^[A-Z][A-Z0-9.-]{0,29}\.O$/u.test(securityCode)) {
      throw new MarketDataError('Market cards currently support Nasdaq ordinary shares using stock_finance_data codes such as AAPL.O');
    }
    const result = await this.temporaryCsv(lease, 'stock_finance_data_get_stock_info', { ticker: securityCode });
    const rows = records(result.rawCsv, metadataFields);
    const record = rows[0];
    if (rows.length !== 1 || !record || record.thscode !== securityCode) {
      throw new MarketDataError('Datasource security metadata does not uniquely identify the requested security');
    }
    if (record.listed_mkt !== '美国NASDAQ证券交易所' || record.security_type !== '海外普通股' || record.listed_status !== '正常上市') {
      throw new MarketDataError('Market cards currently support normally listed Nasdaq ordinary shares');
    }
    const symbol = record.stock_code;
    if (!symbol || !/^[A-Z][A-Z0-9.-]{0,29}$/u.test(symbol)) {
      throw new MarketDataError('Datasource security metadata has an unsupported native symbol');
    }
    return { symbol, evidence: { ...result.evidence, record } };
  }

  async resolveSecurity(workspaceId: string, input: CreateMarketCardInput, signal: AbortSignal) {
    return this.connection.withTool(workspaceId, 'call_data_source_tool', signal, async (lease) => {
      const metadata = await this.metadata(lease, input.securityCode);
      return bindingFor(input.securityCode, metadata.symbol, input.adjustment);
    });
  }

  async query(workspaceId: string, binding: MarketSecurityBinding, requestedDate: string, outputDir: string, signal: AbortSignal): Promise<MarketSourceResponse> {
    if (!binding.adapterId.startsWith(adapterVersion + ':NASDAQ:')) throw new MarketDataError('Unsupported market data adapter binding');
    const today = marketQueryDate(this.clock.now(), marketTimezone);
    if (!validMarketDate(requestedDate) || requestedDate > today) {
      throw new MarketDataError('Market query date must be a valid current or historical market date');
    }
    if (requestedDate === today && binding.adjustment !== 'unadjusted') {
      throw new MarketDataError('Current-day adjusted closes cannot yet be verified; use an unadjusted card or an earlier completed market date');
    }
    return this.connection.withTool(workspaceId, 'call_data_source_tool', signal, async (lease) => {
      const metadata = await this.metadata(lease, binding.securityCode);
      const expectedBinding = bindingFor(binding.securityCode, metadata.symbol, binding.adjustment);
      if (Object.entries(expectedBinding).some(([key, value]) => binding[key as keyof MarketSecurityBinding] !== value)) {
        throw new MarketDataError('Datasource security metadata no longer matches the saved market card binding');
      }
      const parameters = {
        ticker: binding.securityCode, start_date: requestedDate, end_date: requestedDate,
        interval: 'D', adjust: adjustments[binding.adjustment],
      };
      let price: Awaited<ReturnType<KimiMarketDataSource['callCsv']>>;
      try {
        price = await this.callCsv(lease, 'stock_finance_data_get_price', parameters, outputDir);
      } catch (error) {
        lease.signal.throwIfAborted();
        if (!(error instanceof MarketSourceError) || error.code !== 'EMPTY_DATA') throw error;
        if ((await readdir(outputDir)).length) throw new MarketDataError('Datasource reported empty data but produced an unexpected output');
        return {
          rawCsv: new Uint8Array(), candidates: [],
          responseText: JSON.stringify({
            adapterVersion, metadata: metadata.evidence,
            price: { dataSourceName, apiName: 'stock_finance_data_get_price', parameters, ...error.evidence },
            result: 'EMPTY_DATA; the source returned no price CSV',
          }, null, 2),
          queryParameters: { adapterId: binding.adapterId, dataSourceName, apiName: 'stock_finance_data_get_price', ...parameters },
          pluginToolCallId: error.evidence.pluginToolCallId, providerRequestId: error.evidence.providerRequestId,
        };
      }
      const evidence: Record<string, unknown> = {
        adapterVersion,
        contract: {
          source: 'Kimi Datasource stock_finance_data description verified 2026-12-09',
          price: 'D/close is the requested daily closing price per ordinary equity share; adjust explicitly overrides the source default',
          finalization: 'A published close for a completed regular session; subsequent provider corrections remain possible',
        },
        metadata: metadata.evidence, price: price.evidence,
      };
      let candidates: MarketQuoteCandidate[] = [];
      try {
        candidates = quoteCandidates(price.rawCsv, binding.adjustment);
        const validation = validateMarketQuote(binding, requestedDate, candidates);
        if (validation.kind === 'success') {
          if (requestedDate < today) {
            evidence['finalization'] = { method: 'historical-daily-close', requestedDate, observedMarketDate: today };
          } else {
            evidence['finalization'] = {
              method: 'independent-current-day-close',
              verification: await verifyYahooMarketClose(metadata.symbol, requestedDate, validation.quote.close, this.clock.now(), lease.signal),
            };
          }
        } else {
          evidence['validation'] = validation;
        }
      } catch (error) {
        lease.signal.throwIfAborted();
        if (!(error instanceof MarketDataError)) throw error;
        evidence['validation'] = { kind: 'invalid', reason: error.message };
        candidates = candidates.length ? candidates.map((row) => ({ ...row, finalized: false })) : [{ finalized: false }];
      }
      lease.signal.throwIfAborted();
      return {
        rawCsv: price.rawCsv, candidates, responseText: JSON.stringify(evidence, null, 2),
        queryParameters: { adapterId: binding.adapterId, dataSourceName, apiName: price.evidence.apiName, ...parameters },
        pluginToolCallId: price.evidence.pluginToolCallId, providerRequestId: price.evidence.providerRequestId,
      };
    });
  }
}

registerScopedService(LifecycleScope.App, IMarketDataSource, KimiMarketDataSource, ScopeActivation.OnDemand, 'marketDataSource');
