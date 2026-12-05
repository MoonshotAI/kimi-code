import * as undiciNpm from 'undici/index.js';

const {
  Agent,
  Client,
  EnvHttpProxyAgent,
  ProxyAgent,
  buildConnector,
  errors,
  fetch,
  getGlobalDispatcher,
  setGlobalDispatcher,
} = undiciNpm;

export {
  Agent,
  Client,
  EnvHttpProxyAgent,
  ProxyAgent,
  buildConnector,
  errors,
  fetch,
  getGlobalDispatcher,
  setGlobalDispatcher,
};

export type Client = InstanceType<typeof Client>;

export type BuildConnectorOptions = undiciNpm.buildConnector.Options;

export type BuildConnectorFn = undiciNpm.buildConnector.connector;

export type Agent = InstanceType<typeof Agent>;

export type EnvHttpProxyAgent = InstanceType<typeof EnvHttpProxyAgent>;

export type ProxyAgent = InstanceType<typeof ProxyAgent>;

export type Dispatcher = undiciNpm.Dispatcher;
