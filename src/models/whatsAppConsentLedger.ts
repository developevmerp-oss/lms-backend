import { Model, DataTypes, Optional } from 'sequelize';
import { sequelize } from '../config/database';

export interface WhatsAppConsentLedgerAttributes {
  id: string;
  phoneNumber: string;
  eventType: string;
  actorType: string;
  actorId?: string | null;
  justification?: string | null;
  eventTimestamp: Date;
  processingStatus: string;
  rejectionReason?: string | null;
  createdAt?: Date;
}

export interface WhatsAppConsentLedgerCreationAttributes
  extends Optional<WhatsAppConsentLedgerAttributes, 'id' | 'actorId' | 'justification' | 'rejectionReason' | 'createdAt'> {}

export class WhatsAppConsentLedger
  extends Model<WhatsAppConsentLedgerAttributes, WhatsAppConsentLedgerCreationAttributes>
  implements WhatsAppConsentLedgerAttributes {
  public id!: string;
  public phoneNumber!: string;
  public eventType!: string;
  public actorType!: string;
  public actorId!: string | null;
  public justification!: string | null;
  public eventTimestamp!: Date;
  public processingStatus!: string;
  public rejectionReason!: string | null;
  public readonly createdAt!: Date;
}

WhatsAppConsentLedger.init(
  {
    id: {
      type: DataTypes.UUID,
      defaultValue: DataTypes.UUIDV4,
      primaryKey: true,
    },
    phoneNumber: {
      type: DataTypes.STRING(20),
      allowNull: false,
    },
    eventType: {
      type: DataTypes.STRING(50),
      allowNull: false,
    },
    actorType: {
      type: DataTypes.STRING(20),
      allowNull: false,
    },
    actorId: {
      type: DataTypes.STRING(100),
      allowNull: true,
    },
    justification: {
      type: DataTypes.TEXT,
      allowNull: true,
    },
    eventTimestamp: {
      type: DataTypes.DATE,
      allowNull: false,
    },
    processingStatus: {
      type: DataTypes.STRING(50),
      allowNull: false,
    },
    rejectionReason: {
      type: DataTypes.TEXT,
      allowNull: true,
    },
  },
  {
    sequelize,
    tableName: 'WhatsAppConsentLedger',
    timestamps: true,
    updatedAt: false,
  }
);

export default WhatsAppConsentLedger;
