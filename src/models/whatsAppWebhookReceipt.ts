import { Model, DataTypes, Optional } from 'sequelize';
import { sequelize } from '../config/database';

export interface WhatsAppWebhookReceiptAttributes {
  id: string;
  semanticEventId: string;
  payload: any;
  status: string;
  retryCount: number;
  claimToken?: string | null;
  workerId?: string | null;
  claimedAt?: Date | null;
  nextAttemptAt?: Date | null;
  processedAt?: Date | null;
  quarantinedAt?: Date | null;
  lastError?: string | null;
  receivedAt?: Date;
  createdAt?: Date;
  updatedAt?: Date;
}

export interface WhatsAppWebhookReceiptCreationAttributes
  extends Optional<
    WhatsAppWebhookReceiptAttributes,
    | 'id'
    | 'status'
    | 'retryCount'
    | 'claimToken'
    | 'workerId'
    | 'claimedAt'
    | 'nextAttemptAt'
    | 'processedAt'
    | 'quarantinedAt'
    | 'lastError'
    | 'receivedAt'
    | 'createdAt'
    | 'updatedAt'
  > {}

export class WhatsAppWebhookReceipt
  extends Model<WhatsAppWebhookReceiptAttributes, WhatsAppWebhookReceiptCreationAttributes>
  implements WhatsAppWebhookReceiptAttributes {
  public id!: string;
  public semanticEventId!: string;
  public payload!: any;
  public status!: string;
  public retryCount!: number;
  public claimToken!: string | null;
  public workerId!: string | null;
  public claimedAt!: Date | null;
  public nextAttemptAt!: Date | null;
  public processedAt!: Date | null;
  public quarantinedAt!: Date | null;
  public lastError!: string | null;
  public readonly receivedAt!: Date;
  public readonly createdAt!: Date;
  public readonly updatedAt!: Date;
}

WhatsAppWebhookReceipt.init(
  {
    id: {
      type: DataTypes.UUID,
      defaultValue: DataTypes.UUIDV4,
      primaryKey: true,
    },
    semanticEventId: {
      type: DataTypes.STRING(128),
      allowNull: false,
      unique: true,
    },
    payload: {
      type: DataTypes.JSONB,
      allowNull: false,
    },
    status: {
      type: DataTypes.STRING(50),
      allowNull: false,
      defaultValue: 'PENDING',
    },
    retryCount: {
      type: DataTypes.INTEGER,
      allowNull: false,
      defaultValue: 0,
    },
    claimToken: {
      type: DataTypes.BIGINT,
      allowNull: true,
    },
    workerId: {
      type: DataTypes.STRING(100),
      allowNull: true,
    },
    claimedAt: {
      type: DataTypes.DATE,
      allowNull: true,
    },
    nextAttemptAt: {
      type: DataTypes.DATE,
      allowNull: true,
    },
    processedAt: {
      type: DataTypes.DATE,
      allowNull: true,
    },
    quarantinedAt: {
      type: DataTypes.DATE,
      allowNull: true,
    },
    lastError: {
      type: DataTypes.TEXT,
      allowNull: true,
    },
    receivedAt: {
      type: DataTypes.DATE,
      allowNull: false,
      defaultValue: DataTypes.NOW,
    },
  },
  {
    sequelize,
    tableName: 'WhatsAppWebhookReceipts',
    timestamps: true,
  }
);

export default WhatsAppWebhookReceipt;
