const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const DEFAULT_CONFIG_PATH = path.join(ROOT, 'data', 'config.json');

const DEFAULTS = {
  host: '0.0.0.0',
  port: 8080,
  databaseUrl: '',
  backupRetentionDays: 30,
  jwtSecret: 'counteros-dev-jwt-secret'
};

function readConfigFile(configPath) {
  const warnings = [];
  if (!fs.existsSync(configPath)) {
    warnings.push('警告：配置读取失败，已使用默认值');
    return { data: {}, warnings };
  }
  try {
    const raw = fs.readFileSync(configPath, 'utf8');
    const data = JSON.parse(raw);
    if (!data || typeof data !== 'object' || Array.isArray(data)) {
      warnings.push('警告：配置读取失败，已使用默认值');
      return { data: {}, warnings };
    }
    return { data, warnings };
  } catch (_err) {
    warnings.push('警告：配置读取失败，已使用默认值');
    return { data: {}, warnings };
  }
}

function pickDatabaseUrl(fileData, env) {
  if (env.DATABASE_URL) {
    return env.DATABASE_URL;
  }
  if (typeof fileData.databaseUrl === 'string' && fileData.databaseUrl) {
    return fileData.databaseUrl;
  }
  if (fileData.database && typeof fileData.database.connectionString === 'string') {
    return fileData.database.connectionString;
  }
  if (fileData.database && typeof fileData.database.url === 'string') {
    return fileData.database.url;
  }
  return DEFAULTS.databaseUrl;
}

function loadConfig(options = {}) {
  const env = options.env || process.env;
  const configPath = options.configPath || env.CONFIG_PATH || DEFAULT_CONFIG_PATH;
  const { data, warnings } = readConfigFile(configPath);

  const host = env.HOST || data.host || DEFAULTS.host;
  const portRaw = env.PORT || data.port || DEFAULTS.port;
  const port = Number(portRaw);
  const databaseUrl = pickDatabaseUrl(data, env);
  const backupRetentionDays = Number(
    data.backupRetentionDays || DEFAULTS.backupRetentionDays
  );
  const jwtSecret = env.JWT_SECRET || data.jwtSecret || DEFAULTS.jwtSecret;

  return {
    host,
    port: Number.isInteger(port) && port > 0 ? port : DEFAULTS.port,
    databaseUrl,
    backupRetentionDays: Number.isInteger(backupRetentionDays) && backupRetentionDays > 0
      ? backupRetentionDays
      : DEFAULTS.backupRetentionDays,
    jwtSecret,
    configPath,
    warnings
  };
}

module.exports = {
  loadConfig,
  DEFAULTS,
  DEFAULT_CONFIG_PATH,
  ROOT
};
