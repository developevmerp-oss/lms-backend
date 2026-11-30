import { Model, DataTypes, Optional } from 'sequelize';
import { sequelize } from '../config/database';

export interface CrmActivityAttributes {
  id: string;
  leadId: string;
  type:
    | 'call_made'
    | 'whatsapp_sent'
    | 'email_sent'
    | 'followup_scheduled'
    | 'followup_completed'
    | 'webinar_attended'
    | 'meeting_scheduled'
    | 'notes_added'
    | 'stage_changed'
    | 'lead_assigned'
    | 'lead_converted';
  title: string;
  description?: string | null;
  performedByAdminId?: string | null;
  performedByAdminName?: string | null;
  metadata?: any;
  createdAt?: Date;
  updatedAt?: Date;
}

export interface CrmActivityCreationAttributes
  extends Optional<
    CrmActivityAttributes,
    'id' | 'description' | 'performedByAdminId' | 'performedByAdminName' | 'metadata'
  > {}

interface CrmActivity extends CrmActivityAttributes {}
class CrmActivity extends Model<CrmActivityAttributes, CrmActivityCreationAttributes> implements CrmActivityAttributes {}

CrmActivity.init(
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
    type: {
      type: DataTypes.STRING,
      allowNull: false,
    },
    title: {
      type: DataTypes.STRING,
      allowNull: false,
    },
    description: {
      type: DataTypes.TEXT,
      allowNull: true,
    },
    performedByAdminId: {
      type: DataTypes.UUID,
      allowNull: true,
      references: { model: 'Users', key: 'id' },
    },
    performedByAdminName: {
      type: DataTypes.STRING,
      allowNull: true,
    },
    metadata: {
      type: DataTypes.JSONB,
      allowNull: true,
    },
  },
  {
    sequelize,
    modelName: 'CrmActivity',
    tableName: 'CrmActivities',
    timestamps: true,
  }
);

export default CrmActivity;
