import { Model, DataTypes, Optional } from 'sequelize';
import { sequelize } from '../config/database';

export interface WhatsAppConsentEvidenceAttributes {
  id: string;
  phoneNumber: string;
  evidenceType: string;
  documentUri: string;
  documentSha256: string;
  consentScope: string;
  collectedAt: Date;
  verifiedByAdminId: string;
  status: string; // 'VALID' | 'REVOKED' | 'EXPIRED'
  revokedAt?: Date | null;
  createdAt?: Date;
}

export interface WhatsAppConsentEvidenceCreationAttributes
  extends Optional<WhatsAppConsentEvidenceAttributes, 'id' | 'consentScope' | 'status' | 'revokedAt' | 'createdAt'> {}

export class WhatsAppConsentEvidence
  extends Model<WhatsAppConsentEvidenceAttributes, WhatsAppConsentEvidenceCreationAttributes>
  implements WhatsAppConsentEvidenceAttributes {
  public id!: string;
  public phoneNumber!: string;
  public evidenceType!: string;
  public documentUri!: string;
  public documentSha256!: string;
  public consentScope!: string;
  public collectedAt!: Date;
  public verifiedByAdminId!: string;
  public status!: string;
  public revokedAt!: Date | null;
  public readonly createdAt!: Date;
}

WhatsAppConsentEvidence.init(
  {
    id: {
      type: DataTypes.UUID,
      defaultValue: DataTypes.UUIDV4,
      primaryKey: true,
    },
    phoneNumber: {
      type: DataTypes.STRING(20),
      allowNull: false,
    },
    evidenceType: {
      type: DataTypes.STRING(50),
      allowNull: false,
    },
    documentUri: {
      type: DataTypes.TEXT,
      allowNull: false,
    },
    documentSha256: {
      type: DataTypes.STRING(64),
      allowNull: false,
    },
    consentScope: {
      type: DataTypes.STRING(100),
      allowNull: false,
      defaultValue: 'ACADEMIC_AND_TRANSACTIONAL',
    },
    collectedAt: {
      type: DataTypes.DATE,
      allowNull: false,
    },
    verifiedByAdminId: {
      type: DataTypes.UUID,
      allowNull: false,
      references: { model: 'Users', key: 'id' },
    },
    status: {
      type: DataTypes.STRING(20),
      allowNull: false,
      defaultValue: 'VALID',
    },
    revokedAt: {
      type: DataTypes.DATE,
      allowNull: true,
    },
  },
  {
    sequelize,
    tableName: 'WhatsAppConsentEvidence',
    timestamps: true,
    updatedAt: false,
  }
);

export default WhatsAppConsentEvidence;
