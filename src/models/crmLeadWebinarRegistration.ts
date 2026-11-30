import { Model, DataTypes, Optional } from 'sequelize';
import { sequelize } from '../config/database';

export interface CrmLeadWebinarRegistrationAttributes {
  id: string;
  leadId: string;
  webinarRegistrationId: string;
  webinarEventId?: string | null;
  attended?: boolean;
  registeredAt?: Date;
  createdAt?: Date;
  updatedAt?: Date;
}

export interface CrmLeadWebinarRegistrationCreationAttributes
  extends Optional<CrmLeadWebinarRegistrationAttributes, 'id' | 'webinarEventId' | 'attended' | 'registeredAt'> {}

interface CrmLeadWebinarRegistration extends CrmLeadWebinarRegistrationAttributes {}
class CrmLeadWebinarRegistration
  extends Model<CrmLeadWebinarRegistrationAttributes, CrmLeadWebinarRegistrationCreationAttributes>
  implements CrmLeadWebinarRegistrationAttributes {}

CrmLeadWebinarRegistration.init(
  {
    id: {
      type: DataTypes.UUID,
      defaultValue: DataTypes.UUIDV4,
      primaryKey: true,
      allowNull: false,
    },
    leadId: {
      type: DataTypes.UUID,
      allowNull: false,
      references: { model: 'CrmLeads', key: 'id' },
      onDelete: 'CASCADE',
    },
    webinarRegistrationId: {
      type: DataTypes.UUID,
      allowNull: false,
      references: { model: 'WebinarRegistrations', key: 'id' },
      onDelete: 'CASCADE',
    },
    webinarEventId: {
      type: DataTypes.UUID,
      allowNull: true,
      references: { model: 'WebinarEvents', key: 'id' },
    },
    attended: {
      type: DataTypes.BOOLEAN,
      defaultValue: false,
    },
    registeredAt: {
      type: DataTypes.DATE,
      defaultValue: DataTypes.NOW,
    },
  },
  {
    sequelize,
    modelName: 'CrmLeadWebinarRegistration',
    tableName: 'CrmLeadWebinarRegistrations',
    indexes: [
      {
        unique: true,
        fields: ['leadId', 'webinarRegistrationId'],
        name: 'idx_lead_webinar_unique',
      },
    ],
    timestamps: true,
  }
);

export default CrmLeadWebinarRegistration;
