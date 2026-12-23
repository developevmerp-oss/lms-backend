import { Model, DataTypes, Optional } from 'sequelize';
import { sequelize } from '../config/database';

/**
 * One bookable time for a 1:1 class.
 *  open     free to book
 *  held     a student is paying for it (released automatically when heldUntil passes)
 *  booked   confirmed, sessionId says which booking
 *  blocked  the admin switched it off
 * isFree: the admin marked this slot free (no payment).
 */
export type OneToOneSlotStatus = 'open' | 'held' | 'booked' | 'blocked';

export interface OneToOneSlotAttributes {
  id: string;
  startsAt: Date;
  endsAt: Date;
  minutes: number;
  isFree: boolean;
  status: OneToOneSlotStatus;
  heldBy?: string | null;
  heldUntil?: Date | null;
  sessionId?: string | null;
  createdAt?: Date;
  updatedAt?: Date;
}

export interface OneToOneSlotCreationAttributes
  extends Optional<OneToOneSlotAttributes, 'id' | 'isFree' | 'status' | 'heldBy' | 'heldUntil' | 'sessionId'> {}

export class OneToOneSlot
  extends Model<OneToOneSlotAttributes, OneToOneSlotCreationAttributes>
  implements OneToOneSlotAttributes
{
  public id!: string;
  public startsAt!: Date;
  public endsAt!: Date;
  public minutes!: number;
  public isFree!: boolean;
  public status!: OneToOneSlotStatus;
  public heldBy?: string | null;
  public heldUntil?: Date | null;
  public sessionId?: string | null;
  public readonly createdAt!: Date;
  public readonly updatedAt!: Date;
}

OneToOneSlot.init(
  {
    id: { type: DataTypes.UUID, defaultValue: DataTypes.UUIDV4, primaryKey: true },
    startsAt: { type: DataTypes.DATE, allowNull: false },
    endsAt: { type: DataTypes.DATE, allowNull: false },
    minutes: { type: DataTypes.INTEGER, allowNull: false },
    isFree: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
    status: { type: DataTypes.STRING(10), allowNull: false, defaultValue: 'open' },
    heldBy: { type: DataTypes.UUID, allowNull: true },
    heldUntil: { type: DataTypes.DATE, allowNull: true },
    sessionId: { type: DataTypes.UUID, allowNull: true },
  },
  {
    sequelize,
    tableName: 'OneToOneSlots',
    timestamps: true,
    // One mentor: two slots can never start at the same moment (also stops double generation)
    indexes: [{ unique: true, fields: ['startsAt'] }, { fields: ['status'] }],
  }
);

export default OneToOneSlot;
