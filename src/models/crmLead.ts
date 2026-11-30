import { Model, DataTypes, Optional } from 'sequelize';
import { sequelize } from '../config/database';

export interface CrmLeadAttributes {
  id: string;
  fullName: string;
  email?: string | null;
  normalizedEmail?: string | null;
  phone?: string | null;
  normalizedPhone?: string | null;
  city?: string | null;
  source: string;
  interestedCourseOrTier?: string | null;
  status: 'new' | 'contacted' | 'interested' | 'followup_required' | 'demo_attended' | 'payment_pending' | 'converted' | 'not_interested' | 'lost';
  priority: 'hot' | 'warm' | 'cold';
  assignedAdminId?: string | null;
  assignedAdminName?: string | null;
  notes?: string | null;
  lastContactedAt?: Date | null;
  nextFollowUpDate?: Date | null;
  
  // Marketing Consent
  whatsappOptIn: boolean;
  emailOptIn: boolean;
  consentSource?: string | null;
  consentDate?: Date | null;

  // Student & Payment Linkage (Separated)
  convertedStudentId?: string | null;
  convertedTransactionId?: string | null;
  convertedAt?: Date | null;

  // Conflict Flagging (if email matches one lead but phone matches another)
  hasConflict: boolean;
  conflictNotes?: string | null;

  // Digital Marketing & Ad Attribution
  adCampaignId?: string | null;
  adCampaignName?: string | null;
  adSetId?: string | null;
  adId?: string | null;
  fbLeadgenId?: string | null;
  googleClickId?: string | null;
  utmMedium?: string | null;
  utmTerm?: string | null;
  utmContent?: string | null;

  deletedAt?: Date | null;
  createdAt?: Date;
  updatedAt?: Date;
}

export interface CrmLeadCreationAttributes extends Optional<
  CrmLeadAttributes,
  | 'id'
  | 'email'
  | 'normalizedEmail'
  | 'phone'
  | 'normalizedPhone'
  | 'city'
  | 'source'
  | 'interestedCourseOrTier'
  | 'status'
  | 'priority'
  | 'assignedAdminId'
  | 'assignedAdminName'
  | 'notes'
  | 'lastContactedAt'
  | 'nextFollowUpDate'
  | 'whatsappOptIn'
  | 'emailOptIn'
  | 'consentSource'
  | 'consentDate'
  | 'convertedStudentId'
  | 'convertedTransactionId'
  | 'convertedAt'
  | 'hasConflict'
  | 'conflictNotes'
  | 'adCampaignId'
  | 'adCampaignName'
  | 'adSetId'
  | 'adId'
  | 'fbLeadgenId'
  | 'googleClickId'
  | 'utmMedium'
  | 'utmTerm'
  | 'utmContent'
  | 'deletedAt'
> {}

interface CrmLead extends CrmLeadAttributes {}
class CrmLead extends Model<CrmLeadAttributes, CrmLeadCreationAttributes> implements CrmLeadAttributes {}

CrmLead.init(
  {
    id: {
      type: DataTypes.UUID,
      defaultValue: DataTypes.UUIDV4,
      primaryKey: true,
      allowNull: false,
    },
    fullName: {
      type: DataTypes.STRING,
      allowNull: false,
    },
    email: {
      type: DataTypes.STRING,
      allowNull: true,
    },
    normalizedEmail: {
      type: DataTypes.STRING,
      allowNull: true,
    },
    phone: {
      type: DataTypes.STRING,
      allowNull: true,
    },
    normalizedPhone: {
      type: DataTypes.STRING,
      allowNull: true,
    },
    city: {
      type: DataTypes.STRING,
      allowNull: true,
    },
    source: {
      type: DataTypes.STRING,
      defaultValue: 'website_enquiry',
    },
    interestedCourseOrTier: {
      type: DataTypes.STRING,
      allowNull: true,
    },
    status: {
      type: DataTypes.ENUM(
        'new',
        'contacted',
        'interested',
        'followup_required',
        'demo_attended',
        'payment_pending',
        'converted',
        'not_interested',
        'lost'
      ),
      defaultValue: 'new',
    },
    priority: {
      type: DataTypes.ENUM('hot', 'warm', 'cold'),
      defaultValue: 'warm',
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
    notes: {
      type: DataTypes.TEXT,
      allowNull: true,
    },
    lastContactedAt: {
      type: DataTypes.DATE,
      allowNull: true,
    },
    nextFollowUpDate: {
      type: DataTypes.DATE,
      allowNull: true,
    },
    whatsappOptIn: {
      type: DataTypes.BOOLEAN,
      defaultValue: false,
    },
    emailOptIn: {
      type: DataTypes.BOOLEAN,
      defaultValue: false,
    },
    consentSource: {
      type: DataTypes.STRING,
      allowNull: true,
    },
    consentDate: {
      type: DataTypes.DATE,
      allowNull: true,
    },
    convertedStudentId: {
      type: DataTypes.UUID,
      allowNull: true,
      references: { model: 'Users', key: 'id' },
    },
    convertedTransactionId: {
      type: DataTypes.UUID,
      allowNull: true,
      references: { model: 'PaymentTransactions', key: 'id' },
    },
    convertedAt: {
      type: DataTypes.DATE,
      allowNull: true,
    },
    hasConflict: {
      type: DataTypes.BOOLEAN,
      defaultValue: false,
    },
    conflictNotes: {
      type: DataTypes.TEXT,
      allowNull: true,
    },
    adCampaignId: {
      type: DataTypes.STRING,
      allowNull: true,
    },
    adCampaignName: {
      type: DataTypes.STRING,
      allowNull: true,
    },
    adSetId: {
      type: DataTypes.STRING,
      allowNull: true,
    },
    adId: {
      type: DataTypes.STRING,
      allowNull: true,
    },
    fbLeadgenId: {
      type: DataTypes.STRING,
      allowNull: true,
    },
    googleClickId: {
      type: DataTypes.STRING,
      allowNull: true,
    },
    utmMedium: {
      type: DataTypes.STRING,
      allowNull: true,
    },
    utmTerm: {
      type: DataTypes.STRING,
      allowNull: true,
    },
    utmContent: {
      type: DataTypes.STRING,
      allowNull: true,
    },
    deletedAt: {
      type: DataTypes.DATE,
      allowNull: true,
    },
  },
  {
    sequelize,
    modelName: 'CrmLead',
    tableName: 'CrmLeads',
    paranoid: true, // Soft-delete support
    timestamps: true,
  }
);

export default CrmLead;
