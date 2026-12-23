import { Model, DataTypes, Optional } from 'sequelize';
import { sequelize } from '../config/database';

/**
 * Keys / settings for an outside service that the admin types into the software (instead of server env vars).
 * One row per provider (for now: 'zoom'). Plain settings live in `config`; the secret is stored encrypted in
 * `secretEnc` (see utils/secretBox.ts) and is never sent back to the browser.
 */
export interface IntegrationSettingAttributes {
  id: string;
  provider: string;
  config: any;
  secretEnc?: string | null;
  lastTestOk?: boolean | null;
  lastTestMessage?: string | null;
  lastTestAt?: Date | null;
  createdAt?: Date;
  updatedAt?: Date;
}

export interface IntegrationSettingCreationAttributes
  extends Optional<IntegrationSettingAttributes, 'id' | 'secretEnc' | 'lastTestOk' | 'lastTestMessage' | 'lastTestAt'> {}

export class IntegrationSetting
  extends Model<IntegrationSettingAttributes, IntegrationSettingCreationAttributes>
  implements IntegrationSettingAttributes
{
  public id!: string;
  public provider!: string;
  public config!: any;
  public secretEnc?: string | null;
  public lastTestOk?: boolean | null;
  public lastTestMessage?: string | null;
  public lastTestAt?: Date | null;
  public readonly createdAt!: Date;
  public readonly updatedAt!: Date;
}

IntegrationSetting.init(
  {
    id: { type: DataTypes.UUID, defaultValue: DataTypes.UUIDV4, primaryKey: true },
    provider: { type: DataTypes.STRING(50), allowNull: false, unique: true },
    config: { type: DataTypes.JSONB, allowNull: false, defaultValue: {} },
    secretEnc: { type: DataTypes.TEXT, allowNull: true },
    lastTestOk: { type: DataTypes.BOOLEAN, allowNull: true },
    lastTestMessage: { type: DataTypes.TEXT, allowNull: true },
    lastTestAt: { type: DataTypes.DATE, allowNull: true },
  },
  { sequelize, tableName: 'integration_settings', timestamps: true }
);

export default IntegrationSetting;
