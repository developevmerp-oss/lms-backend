import { Model, DataTypes, Optional } from 'sequelize';
import { sequelize } from '../config/database';
import User from './user';
import Course from './course';

export interface CertificateAttributes {
  id: string;
  title: string;
  certificateUrl: string;
  studentId: string;
  courseId?: string | null;
  levelCode?: string | null;
  createdAt?: Date;
  updatedAt?: Date;
}

export interface CertificateCreationAttributes extends Optional<CertificateAttributes, 'id' | 'courseId' | 'levelCode'> {}


interface Certificate extends CertificateAttributes {
  id: string;
  title: string;
  certificateUrl: string;
  studentId: string;
  courseId?: string | null;
  levelCode?: string | null;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

class Certificate extends Model<CertificateAttributes, CertificateCreationAttributes> implements CertificateAttributes {
}

Certificate.init(
  {
    id: {
      type: DataTypes.UUID,
      defaultValue: DataTypes.UUIDV4,
      primaryKey: true,
      allowNull: false,
    },
    title: {
      type: DataTypes.STRING,
      allowNull: false,
    },
    certificateUrl: {
      type: DataTypes.STRING,
      allowNull: false,
    },
    studentId: {
      type: DataTypes.UUID,
      allowNull: false,
      references: {
        model: 'Users',
        key: 'id'
      },
      onDelete: 'CASCADE'
    },
    courseId: {
      type: DataTypes.UUID,
      allowNull: true,
      references: {
        model: 'Courses',
        key: 'id'
      },
      onDelete: 'CASCADE'
    },
    levelCode: {
      type: DataTypes.STRING(50),
      allowNull: true,
    },
  },
  {
    sequelize,
    modelName: 'Certificate',
    tableName: 'Certificates',
  }
);

// Associations
User.hasMany(Certificate, { foreignKey: 'studentId', as: 'certificates' });
Certificate.belongsTo(User, { foreignKey: 'studentId', as: 'student' });

Course.hasMany(Certificate, { foreignKey: 'courseId', as: 'certificates' });
Certificate.belongsTo(Course, { foreignKey: 'courseId', as: 'course' });

export default Certificate;
