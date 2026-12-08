import 'dotenv/config';

const developmentDefaults = {
  JWT_SECRET: 'dashmint-super-secret-key-2026',
  ENCRYPTION_KEY: 'dashmint-dev-fallback-encryption-key-2026'
};

export function getSecret(name: keyof typeof developmentDefaults): string {
  const configured = process.env[name];
  if (process.env.NODE_ENV === 'production' && (!configured?.trim() || configured === developmentDefaults[name])) {
    throw new Error(`${name} must be provisioned before running Dashmint in production.`);
  }
  return configured || developmentDefaults[name];
}
