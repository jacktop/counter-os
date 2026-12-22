const fs = require('fs');
const os = require('os');
const path = require('path');

describe('config.js', () => {
  it('配置文件缺失时返回默认值并给出警告', () => {
    const { loadConfig } = require('../server/config');
    const missing = path.join(os.tmpdir(), `missing-counteros-${Date.now()}.json`);
    const result = loadConfig({ configPath: missing, env: {} });
    expect(result.host).toBe('0.0.0.0');
    expect(result.port).toBe(8080);
    expect(result.warnings.length).toBeGreaterThan(0);
    expect(result.warnings.join('')).toMatch(/默认值|配置/);
  });

  it('配置文件格式错误时返回默认值并给出警告', () => {
    const { loadConfig } = require('../server/config');
    const file = path.join(os.tmpdir(), `bad-counteros-${Date.now()}.json`);
    fs.writeFileSync(file, '{not-json');
    const result = loadConfig({ configPath: file, env: {} });
    expect(result.host).toBe('0.0.0.0');
    expect(result.port).toBe(8080);
    expect(result.warnings.length).toBeGreaterThan(0);
  });

  it('可被配置文件覆盖监听地址与端口', () => {
    const { loadConfig } = require('../server/config');
    const file = path.join(os.tmpdir(), `ok-counteros-${Date.now()}.json`);
    fs.writeFileSync(file, JSON.stringify({
      host: '127.0.0.1',
      port: 18081,
      databaseUrl: 'postgresql://example'
    }));
    const result = loadConfig({ configPath: file, env: {} });
    expect(result.host).toBe('127.0.0.1');
    expect(result.port).toBe(18081);
    expect(result.databaseUrl).toBe('postgresql://example');
    expect(result.warnings).toEqual([]);
  });
});
