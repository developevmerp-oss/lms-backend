import { Model, DataTypes } from 'sequelize';
import { sequelize } from '../config/database';

export interface WhatsAppConsentMasterAttributes {
  phoneNumber: string;
  status: string; // 'OPTED_IN' | 'OPTED_OUT'
  lastEventType: string;
  lastEventTimestamp: Date;
  lastAdminUserId?: string | null;
  lastAdminReason?: string | null;
  lastAdminActionAt?: Date | null;
  lastAdminEventType?: string | null;
  updatedAt?: Date;
}

export class WhatsAppConsentMaster
  extends Model<WhatsAppConsentMasterAttributes>
  implements WhatsAppConsentMasterAttributes {
  public phoneNumber!: string;
  public status!: string;
  public lastEventType!: string;
  public lastEventTimestamp!: Date;
  public lastAdminUserId!: string | null;
  public lastAdminReason!: string | null;
  public lastAdminActionAt!: Date | null;
  public lastAdminEventType!: string | null;
  public readonly updatedAt!: Date;
}

WhatsAppConsentMaster.init(
  {
    phoneNumber: {
      type: DataTypes.STRING(20),
      primaryKey: true,
      allowNull: false,
    },
    status: {
      type: DataTypes.STRING(20),
      allowNull: false,
      defaultValue: 'OPTED_IN',
    },
    lastEventType: {
      type: DataTypes.STRING(50),
      allowNull: false,
    },
    lastEventTimestamp: {
      type: DataTypes.DATE,
      allowNull: false,
    },
    lastAdminUserId: {
      type: DataTypes.UUID,
      allowNull: true,
      references: { model: 'Users', key: 'id' },
    },
    lastAdminReason: {
      type: DataTypes.TEXT,
      allowNull: true,
    },
    lastAdminActionAt: {
      type: DataTypes.DATE,
      allowNull: true,
    },
    lastAdminEventType: {
      type: DataTypes.STRING(50),
      allowNull: true,
    },
  },
  {
    sequelize,
    tableName: 'WhatsAppConsentMaster',
    timestamps: true,
    createdAt: false,
  }
);

export default WhatsAppConsentMaster;
