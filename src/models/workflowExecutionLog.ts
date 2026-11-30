import { Model, DataTypes, Optional } from 'sequelize';
import { sequelize } from '../config/database';

export interface WorkflowExecutionLogAttributes {
  id: string;
  workflowId: string;
  triggerEntityId?: string | null;
  status: 'SUCCESS' | 'FAILED' | 'SKIPPED';
  executionLog: any;
  errorMessage?: string | null;
  executedAt: Date;
  createdAt?: Date;
  updatedAt?: Date;
}

export interface WorkflowExecutionLogCreationAttributes
  extends Optional<WorkflowExecutionLogAttributes, 'id' | 'triggerEntityId' | 'executionLog' | 'errorMessage' | 'executedAt' | 'createdAt' | 'updatedAt'> {}

export class WorkflowExecutionLog
  extends Model<WorkflowExecutionLogAttributes, WorkflowExecutionLogCreationAttributes>
  implements WorkflowExecutionLogAttributes
{
  public id!: string;
  public workflowId!: string;
  public triggerEntityId?: string | null;
  public status!: 'SUCCESS' | 'FAILED' | 'SKIPPED';
  public executionLog!: any;
  public errorMessage?: string | null;
  public readonly executedAt!: Date;
  public readonly createdAt!: Date;
  public readonly updatedAt!: Date;
}

WorkflowExecutionLog.init(
  {
    id: {
      type: DataTypes.UUID,
      defaultValue: DataTypes.UUIDV4,
      primaryKey: true,
    },
    workflowId: {
      type: DataTypes.UUID,
      allowNull: false,
      references: { model: 'AutomationWorkflows', key: 'id' },
      onDelete: 'CASCADE',
    },
    triggerEntityId: {
      type: DataTypes.STRING(255),
      allowNull: true,
    },
    status: {
      type: DataTypes.STRING(50),
      allowNull: false,
    },
    executionLog: {
      type: DataTypes.JSONB,
      defaultValue: {},
    },
    errorMessage: {
      type: DataTypes.TEXT,
      allowNull: true,
    },
    executedAt: {
      type: DataTypes.DATE,
      defaultValue: DataTypes.NOW,
    },
  },
  {
    sequelize,
    modelName: 'WorkflowExecutionLog',
    tableName: 'WorkflowExecutionLogs',
    timestamps: true,
  }
);

export default WorkflowExecutionLog;
