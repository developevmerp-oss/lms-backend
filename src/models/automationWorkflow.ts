import { Model, DataTypes, Optional } from 'sequelize';
import { sequelize } from '../config/database';

export interface AutomationWorkflowAttributes {
  id: string;
  name: string;
  triggerType: 'NEW_LEAD' | 'WEBINAR_REGISTRATION' | 'PAYMENT_COMPLETED' | 'INSTALLMENT_DUE' | 'STUDENT_ENROLLED';
  conditions: any[];
  actions: any[];
  isActive: boolean;
  executionCount: number;
  lastExecutedAt?: Date | null;
  createdAt?: Date;
  updatedAt?: Date;
}

export interface AutomationWorkflowCreationAttributes
  extends Optional<AutomationWorkflowAttributes, 'id' | 'conditions' | 'actions' | 'isActive' | 'executionCount' | 'lastExecutedAt'> {}

export class AutomationWorkflow
  extends Model<AutomationWorkflowAttributes, AutomationWorkflowCreationAttributes>
  implements AutomationWorkflowAttributes
{
  public id!: string;
  public name!: string;
  public triggerType!: 'NEW_LEAD' | 'WEBINAR_REGISTRATION' | 'PAYMENT_COMPLETED' | 'INSTALLMENT_DUE' | 'STUDENT_ENROLLED';
  public conditions!: any[];
  public actions!: any[];
  public isActive!: boolean;
  public executionCount!: number;
  public lastExecutedAt?: Date | null;
  public readonly createdAt!: Date;
  public readonly updatedAt!: Date;
}

AutomationWorkflow.init(
  {
    id: {
      type: DataTypes.UUID,
      defaultValue: DataTypes.UUIDV4,
      primaryKey: true,
    },
    name: {
      type: DataTypes.STRING(255),
      allowNull: false,
    },
    triggerType: {
      type: DataTypes.STRING(100),
      allowNull: false,
    },
    conditions: {
      type: DataTypes.JSONB,
      defaultValue: [],
    },
    actions: {
      type: DataTypes.JSONB,
      defaultValue: [],
    },
    isActive: {
      type: DataTypes.BOOLEAN,
      defaultValue: true,
    },
    executionCount: {
      type: DataTypes.INTEGER,
      defaultValue: 0,
    },
    lastExecutedAt: {
      type: DataTypes.DATE,
      allowNull: true,
    },
  },
  {
    sequelize,
    modelName: 'AutomationWorkflow',
    tableName: 'AutomationWorkflows',
    timestamps: true,
  }
);

export default AutomationWorkflow;
