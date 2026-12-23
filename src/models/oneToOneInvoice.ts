import { Model, DataTypes, Optional } from 'sequelize';
import { sequelize } from '../config/database';

/**
 * A GST invoice or credit note for a paid 1:1 session. Only made when the admin approves it.
 *
 *  requested  the student asked for an invoice (or a refund created a credit note): waiting for the admin
 *  issued     the admin approved it: it has a number and is final (never edited)
 *  rejected   the admin said no, with a reason (a student can ask again)
 *
 * A credit note points to the invoice it reduces. All money is in paise and the amount is what the student paid,
 * treated as including GST (the tax is worked out backwards from it).
 */
export type InvoiceKind = 'invoice' | 'credit_note';
export type InvoiceStatus = 'requested' | 'issued' | 'rejected';

export interface InvoiceSeller {
  businessName: string;
  gstNumber: string;
  address: string;
}

export interface OneToOneInvoiceAttributes {
  id: string;
  sessionId: string;
  studentId: string;
  kind: InvoiceKind;
  status: InvoiceStatus;
  number?: string | null;
  invoiceId?: string | null; // credit note -> the invoice it belongs to
  totalPaise: number;
  taxablePaise: number;
  gstPaise: number;
  gstRate: number;
  billingName: string;
  billingGstin?: string | null;
  billingAddress?: string | null;
  seller?: InvoiceSeller | null; // copied when issued, so later settings changes never alter an issued document
  description: string;
  reason?: string | null; // why a credit note was made, or why a request was rejected
  requestedAt: Date;
  issuedAt?: Date | null;
  decidedAt?: Date | null;
  createdAt?: Date;
  updatedAt?: Date;
}

export interface OneToOneInvoiceCreationAttributes
  extends Optional<OneToOneInvoiceAttributes, 'id' | 'status' | 'number' | 'invoiceId' | 'billingGstin' | 'billingAddress' | 'seller' | 'reason' | 'requestedAt' | 'issuedAt' | 'decidedAt'> {}

export class OneToOneInvoice
  extends Model<OneToOneInvoiceAttributes, OneToOneInvoiceCreationAttributes>
  implements OneToOneInvoiceAttributes
{
  public id!: string;
  public sessionId!: string;
  public studentId!: string;
  public kind!: InvoiceKind;
  public status!: InvoiceStatus;
  public number?: string | null;
  public invoiceId?: string | null;
  public totalPaise!: number;
  public taxablePaise!: number;
  public gstPaise!: number;
  public gstRate!: number;
  public billingName!: string;
  public billingGstin?: string | null;
  public billingAddress?: string | null;
  public seller?: InvoiceSeller | null;
  public description!: string;
  public reason?: string | null;
  public requestedAt!: Date;
  public issuedAt?: Date | null;
  public decidedAt?: Date | null;
  public readonly createdAt!: Date;
  public readonly updatedAt!: Date;
}

OneToOneInvoice.init(
  {
    id: { type: DataTypes.UUID, defaultValue: DataTypes.UUIDV4, primaryKey: true },
    sessionId: { type: DataTypes.UUID, allowNull: false },
    studentId: { type: DataTypes.UUID, allowNull: false },
    kind: { type: DataTypes.STRING(12), allowNull: false },
    status: { type: DataTypes.STRING(10), allowNull: false, defaultValue: 'requested' },
    number: { type: DataTypes.STRING(40), allowNull: true, unique: true },
    invoiceId: { type: DataTypes.UUID, allowNull: true },
    totalPaise: { type: DataTypes.INTEGER, allowNull: false },
    taxablePaise: { type: DataTypes.INTEGER, allowNull: false },
    gstPaise: { type: DataTypes.INTEGER, allowNull: false },
    gstRate: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 0 },
    billingName: { type: DataTypes.STRING(150), allowNull: false },
    billingGstin: { type: DataTypes.STRING(20), allowNull: true },
    billingAddress: { type: DataTypes.STRING(400), allowNull: true },
    seller: { type: DataTypes.JSONB, allowNull: true },
    description: { type: DataTypes.STRING(300), allowNull: false },
    reason: { type: DataTypes.STRING(500), allowNull: true },
    requestedAt: { type: DataTypes.DATE, allowNull: false, defaultValue: DataTypes.NOW },
    issuedAt: { type: DataTypes.DATE, allowNull: true },
    decidedAt: { type: DataTypes.DATE, allowNull: true },
  },
  { sequelize, tableName: 'OneToOneInvoices', timestamps: true, indexes: [{ fields: ['sessionId'] }, { fields: ['studentId'] }, { fields: ['status'] }] }
);

export default OneToOneInvoice;
