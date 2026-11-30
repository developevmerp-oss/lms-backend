import { Model, DataTypes, Optional } from 'sequelize';
import { sequelize } from '../config/database';

export interface SocialAccountConnectionAttributes {
  id: string;
  platform: 'FACEBOOK_PAGE' | 'INSTAGRAM_BUSINESS';
  accountId: string;
  accountName: string;
  pageAccessTokenEncrypted?: string | null;
  tokenExpiresAt?: Date | null;
  status: 'ACTIVE' | 'EXPIRED' | 'DISCONNECTED';
  permissions?: string[];
  metadata?: any;
  createdAt?: Date;
  updatedAt?: Date;
}

export interface SocialAccountConnectionCreationAttributes
  extends Optional<SocialAccountConnectionAttributes, 'id' | 'pageAccessTokenEncrypted' | 'tokenExpiresAt' | 'status' | 'permissions' | 'metadata'> {}

export class SocialAccountConnection
  extends Model<SocialAccountConnectionAttributes, SocialAccountConnectionCreationAttributes>
  implements SocialAccountConnectionAttributes
{
  public id!: string;
  public platform!: 'FACEBOOK_PAGE' | 'INSTAGRAM_BUSINESS';
  public accountId!: string;
  public accountName!: string;
  public pageAccessTokenEncrypted?: string | null;
  public tokenExpiresAt?: Date | null;
  public status!: 'ACTIVE' | 'EXPIRED' | 'DISCONNECTED';
  public permissions?: string[];
  public metadata?: any;
  public readonly createdAt!: Date;
  public readonly updatedAt!: Date;
}

SocialAccountConnection.init(
  {
    id: {
      type: DataTypes.UUID,
      defaultValue: DataTypes.UUIDV4,
      primaryKey: true,
    },
    platform: {
      type: DataTypes.STRING(50),
      allowNull: false,
    },
    accountId: {
      type: DataTypes.STRING(255),
      allowNull: false,
    },
    accountName: {
      type: DataTypes.STRING(255),
      allowNull: false,
    },
    pageAccessTokenEncrypted: {
      type: DataTypes.TEXT,
      allowNull: true,
    },
    tokenExpiresAt: {
      type: DataTypes.DATE,
      allowNull: true,
    },
    status: {
      type: DataTypes.STRING(50),
      allowNull: false,
      defaultValue: 'ACTIVE',
    },
    permissions: {
      type: DataTypes.JSONB,
      defaultValue: [],
    },
    metadata: {
      type: DataTypes.JSONB,
      defaultValue: {},
    },
  },
  {
    sequelize,
    modelName: 'SocialAccountConnection',
    tableName: 'SocialAccountConnections',
    timestamps: true,
  }
);

export default SocialAccountConnection;
