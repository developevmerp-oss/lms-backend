import { Model, DataTypes, Optional } from 'sequelize';
import { sequelize } from '../config/database';

export interface WhatsAppLegalHoldAttributes {
  id: string;
  operationalQueueId: string;
  holdReason: string;
  actorAdminId: string;
  status: string; // 'ACTIVE' | 'RELEASED'
  releasedAt?: Date | null;
  releaseAdminId?: string | null;
  createdAt?: Date;
  updatedAt?: Date;
}

export interface WhatsAppLegalHoldCreationAttributes
  extends Optional<WhatsAppLegalHoldAttributes, 'id' | 'status' | 'releasedAt' | 'releaseAdminId' | 'createdAt' | 'updatedAt'> {}

export class WhatsAppLegalHold
  extends Model<WhatsAppLegalHoldAttributes, WhatsAppLegalHoldCreationAttributes>
  implements WhatsAppLegalHoldAttributes {
  public id!: string;
  public operationalQueueId!: string;
  public holdReason!: string;
  public actorAdminId!: string;
  public status!: string;
  public releasedAt!: Date | null;
  public releaseAdminId!: string | null;
  public readonly createdAt!: Date;
  public readonly updatedAt!: Date;
}

WhatsAppLegalHold.init(
  {
    id: {
      type: DataTypes.UUID,
      defaultValue: DataTypes.UUIDV4,
      primaryKey: true,
    },
    operationalQueueId: {
      type: DataTypes.UUID,
      allowNull: false,
      references: { model: 'WhatsAppMessageQueue', key: 'id' },
    },
    holdReason: {
      type: DataTypes.TEXT,
      allowNull: false,
    },
    actorAdminId: {
      type: DataTypes.UUID,
      allowNull: false,
      references: { model: 'Users', key: 'id' },
    },
    status: {
      type: DataTypes.STRING(20),
      allowNull: false,
      defaultValue: 'ACTIVE',
    },
    releasedAt: {
      type: DataTypes.DATE,
      allowNull: true,
    },
    releaseAdminId: {
      type: DataTypes.UUID,
      allowNull: true,
      references: { model: 'Users', key: 'id' },
    },
  },
  {
    sequelize,
    tableName: 'WhatsAppLegalHolds',
    timestamps: true,
  }
);

export default WhatsAppLegalHold;
