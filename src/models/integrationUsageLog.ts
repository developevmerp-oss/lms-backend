import { Model, DataTypes, Optional } from 'sequelize';
import { sequelize } from '../config/database';

export interface IntegrationUsageLogAttributes {
  id: string;
  serviceName: 'WHATSAPP_CLOUD_API' | 'GEMINI_AI' | 'META_MARKETING_API' | 'GOOGLE_ADS_API';
  metricType: 'MESSAGES_SENT' | 'AI_PROMPT_TOKENS' | 'AI_RESPONSE_TOKENS' | 'AD_SPEND_ESTIMATE';
  units: number;
  estimatedCostInr: number;
  periodDate: Date;
  details?: any;
  createdAt?: Date;
  updatedAt?: Date;
}

export interface IntegrationUsageLogCreationAttributes
  extends Optional<IntegrationUsageLogAttributes, 'id' | 'units' | 'estimatedCostInr' | 'periodDate' | 'details'> {}

export class IntegrationUsageLog
  extends Model<IntegrationUsageLogAttributes, IntegrationUsageLogCreationAttributes>
  implements IntegrationUsageLogAttributes
{
  public id!: string;
  public serviceName!: 'WHATSAPP_CLOUD_API' | 'GEMINI_AI' | 'META_MARKETING_API' | 'GOOGLE_ADS_API';
  public metricType!: 'MESSAGES_SENT' | 'AI_PROMPT_TOKENS' | 'AI_RESPONSE_TOKENS' | 'AD_SPEND_ESTIMATE';
  public units!: number;
  public estimatedCostInr!: number;
  public periodDate!: Date;
  public details?: any;
  public readonly createdAt!: Date;
  public readonly updatedAt!: Date;
}

IntegrationUsageLog.init(
  {
    id: {
      type: DataTypes.UUID,
      defaultValue: DataTypes.UUIDV4,
      primaryKey: true,
    },
    serviceName: {
      type: DataTypes.STRING(100),
      allowNull: false,
    },
    metricType: {
      type: DataTypes.STRING(100),
      allowNull: false,
    },
    units: {
      type: DataTypes.DECIMAL(12, 2),
      defaultValue: 0,
    },
    estimatedCostInr: {
      type: DataTypes.DECIMAL(12, 2),
      defaultValue: 0,
    },
    periodDate: {
      type: DataTypes.DATEONLY,
      defaultValue: DataTypes.NOW,
    },
    details: {
      type: DataTypes.JSONB,
      defaultValue: {},
    },
  },
  {
    sequelize,
    modelName: 'IntegrationUsageLog',
    tableName: 'IntegrationUsageLogs',
    timestamps: true,
  }
);

export default IntegrationUsageLog;
