import { Model, DataTypes, Optional } from 'sequelize';
import { sequelize } from '../config/database';

export interface WhatsAppAdminAuditLogAttributes {
  id: string;
  queueId: string;
  action: string;
  adminUserId?: string | null;
  details: any;
  createdAt?: Date;
}

export interface WhatsAppAdminAuditLogCreationAttributes
  extends Optional<WhatsAppAdminAuditLogAttributes, 'id' | 'adminUserId' | 'details' | 'createdAt'> {}

export class WhatsAppAdminAuditLog
  extends Model<WhatsAppAdminAuditLogAttributes, WhatsAppAdminAuditLogCreationAttributes>
  implements WhatsAppAdminAuditLogAttributes {
  public id!: string;
  public queueId!: string;
  public action!: string;
  public adminUserId!: string | null;
  public details!: any;
  public readonly createdAt!: Date;
}

WhatsAppAdminAuditLog.init(
  {
    id: {
      type: DataTypes.UUID,
      defaultValue: DataTypes.UUIDV4,
      primaryKey: true,
    },
    queueId: {
      type: DataTypes.UUID,
      allowNull: false,
    },
    action: {
      type: DataTypes.STRING(100),
      allowNull: false,
    },
    adminUserId: {
      type: DataTypes.UUID,
      allowNull: true,
      references: { model: 'Users', key: 'id' },
    },
    details: {
      type: DataTypes.JSONB,
      allowNull: false,
      defaultValue: {},
    },
  },
  {
    sequelize,
    tableName: 'WhatsAppAdminAuditLog',
    timestamps: true,
    updatedAt: false,
  }
);

export default WhatsAppAdminAuditLog;
