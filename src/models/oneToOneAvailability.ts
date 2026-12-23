import { Model, DataTypes, Optional } from 'sequelize';
import { sequelize } from '../config/database';

/** All 1:1 settings as one JSON document (a single row, key "default"). See oneToOneSettings.service.ts. */
export interface OneToOneSettingAttributes {
  id: string;
  key: string;
  data: any;
  createdAt?: Date;
  updatedAt?: Date;
}
export interface OneToOneSettingCreationAttributes extends Optional<OneToOneSettingAttributes, 'id'> {}

export class OneToOneSetting
  extends Model<OneToOneSettingAttributes, OneToOneSettingCreationAttributes>
  implements OneToOneSettingAttributes
{
  public id!: string;
  public key!: string;
  public data!: any;
  public readonly createdAt!: Date;
  public readonly updatedAt!: Date;
}

OneToOneSetting.init(
  {
    id: { type: DataTypes.UUID, defaultValue: DataTypes.UUIDV4, primaryKey: true },
    key: { type: DataTypes.STRING(50), allowNull: false, unique: true },
    data: { type: DataTypes.JSONB, allowNull: false, defaultValue: {} },
  },
  { sequelize, tableName: 'OneToOneSettings', timestamps: true }
);
