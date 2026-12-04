import { Model, DataTypes, Optional } from 'sequelize';
import { sequelize } from '../config/database';

export type RewardRedemptionStatus = 'pending' | 'approved' | 'fulfilled' | 'cancelled';

export interface RewardRedemptionAttributes {
  id: string;
  userId: string;
  rewardId: string;
  rewardTitle: string;
  pointCost: number;
  status: RewardRedemptionStatus;
  adminNotes?: string | null;
  isReadByAdmin: boolean;
  fulfilledAt?: Date | null;
  createdAt?: Date;
  updatedAt?: Date;
}

export interface RewardRedemptionCreationAttributes
  extends Optional<RewardRedemptionAttributes, 'id' | 'status' | 'adminNotes' | 'isReadByAdmin' | 'fulfilledAt'> {}

class RewardRedemption
  extends Model<RewardRedemptionAttributes, RewardRedemptionCreationAttributes>
  implements RewardRedemptionAttributes
{
  public id!: string;
  public userId!: string;
  public rewardId!: string;
  public rewardTitle!: string;
  public pointCost!: number;
  public status!: RewardRedemptionStatus;
  public adminNotes!: string | null;
  public isReadByAdmin!: boolean;
  public fulfilledAt!: Date | null;
  public readonly createdAt!: Date;
  public readonly updatedAt!: Date;
}

RewardRedemption.init(
  {
    id: {
      type: DataTypes.UUID,
      defaultValue: DataTypes.UUIDV4,
      primaryKey: true,
      allowNull: false,
    },
    userId: {
      type: DataTypes.UUID,
      allowNull: false,
    },
    rewardId: {
      type: DataTypes.UUID,
      allowNull: false,
    },
    rewardTitle: {
      type: DataTypes.STRING,
      allowNull: false,
    },
    pointCost: {
      type: DataTypes.INTEGER,
      allowNull: false,
      defaultValue: 0,
    },
    status: {
      type: DataTypes.STRING(30),
      allowNull: false,
      defaultValue: 'pending',
    },
    adminNotes: {
      type: DataTypes.TEXT,
      allowNull: true,
    },
    isReadByAdmin: {
      type: DataTypes.BOOLEAN,
      allowNull: false,
      defaultValue: false,
    },
    fulfilledAt: {
      type: DataTypes.DATE,
      allowNull: true,
    },
  },
  {
    sequelize,
    modelName: 'RewardRedemption',
    tableName: 'RewardRedemptions',
  }
);

export default RewardRedemption;

