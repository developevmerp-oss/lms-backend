import { Model, DataTypes, Optional } from 'sequelize';
import { sequelize } from '../config/database';

export interface CrmFollowUpAttributes {
  id: string;
  leadId: string;
  scheduledAt: Date;
  title: string;
  notes?: string | null;
  status: 'pending' | 'completed' | 'cancelled';
  completedAt?: Date | null;
  completionNotes?: string | null;
  assignedAdminId?: string | null;
  assignedAdminName?: string | null;
  createdByAdminId?: string | null;
  createdAt?: Date;
  updatedAt?: Date;
}

export interface CrmFollowUpCreationAttributes
  extends Optional<
    CrmFollowUpAttributes,
    | 'id'
    | 'notes'
    | 'status'
    | 'completedAt'
    | 'completionNotes'
    | 'assignedAdminId'
    | 'assignedAdminName'
    | 'createdByAdminId'
  > {}

interface CrmFollowUp extends CrmFollowUpAttributes {}
class CrmFollowUp extends Model<CrmFollowUpAttributes, CrmFollowUpCreationAttributes> implements CrmFollowUpAttributes {}

CrmFollowUp.init(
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
    scheduledAt: {
      type: DataTypes.DATE,
      allowNull: false,
    },
    title: {
      type: DataTypes.STRING,
      allowNull: false,
    },
    notes: {
      type: DataTypes.TEXT,
      allowNull: true,
    },
    status: {
      type: DataTypes.ENUM('pending', 'completed', 'cancelled'),
      defaultValue: 'pending',
    },
    completedAt: {
      type: DataTypes.DATE,
      allowNull: true,
    },
    completionNotes: {
      type: DataTypes.TEXT,
      allowNull: true,
    },
    assignedAdminId: {
      type: DataTypes.UUID,
      allowNull: true,
      references: { model: 'Users', key: 'id' },
    },
    assignedAdminName: {
      type: DataTypes.STRING,
      allowNull: true,
    },
    createdByAdminId: {
      type: DataTypes.UUID,
      allowNull: true,
      references: { model: 'Users', key: 'id' },
    },
  },
  {
    sequelize,
    modelName: 'CrmFollowUp',
    tableName: 'CrmFollowUps',
    timestamps: true,
  }
);

export default CrmFollowUp;
