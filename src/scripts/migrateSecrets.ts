import { Sequelize } from 'sequelize';
import { encryptSecret, isEncrypted, getEncryptionKey } from '../utils/crypto.util';

export interface MigrationOptions {
  apply?: boolean;
  dryRun?: boolean;
  sequelize?: any;
}

export interface MigrationResult {
  success: boolean;
  totalRecordsFound: number;
  recordsNeedingEncryption: number;
  recordsAlreadyEncrypted: number;
  recordsUpdated: number;
  skipped: boolean;
  isDryRun: boolean;
  error?: string;
}

/**
 * Safe, idempotent migration utility for encrypting legacy plaintext RAZORPAY_KEY_SECRET records in SystemSettings.
 * 
 * Safety Guarantees:
 * 1. Default mode is DRY RUN. Changes are only committed when options.apply === true.
 * 2. Uses atomic database transactions with row-level locks (FOR UPDATE).
 * 3. Never prints secret plaintext or ciphertext to stdout/logs.
 * 4. Idempotent: skips records that already begin with 'enc:v1:'.
 * 5. Validates ENCRYPTION_KEY prior to executing any database updates.
 * 6. Never overwrites a valid secret with an empty or malformed string.
 */
export async function runSecretsMigration(options: MigrationOptions = {}): Promise<MigrationResult> {
  const isDryRun = options.dryRun !== false && !options.apply;

  // 1. Verify ENCRYPTION_KEY format and presence upfront
  try {
    getEncryptionKey();
  } catch (keyErr: any) {
    return {
      success: false,
      totalRecordsFound: 0,
      recordsNeedingEncryption: 0,
      recordsAlreadyEncrypted: 0,
      recordsUpdated: 0,
      skipped: true,
      isDryRun,
      error: keyErr?.message || 'ENCRYPTION_KEY_INVALID',
    };
  }

  // 2. Resolve database connection
  let dbInstance = options.sequelize;
  if (!dbInstance) {
    const rawUrl = process.env.DATABASE_URL || process.env.DB_URL;
    if (!rawUrl) {
      return {
        success: false,
        totalRecordsFound: 0,
        recordsNeedingEncryption: 0,
        recordsAlreadyEncrypted: 0,
        recordsUpdated: 0,
        skipped: true,
        isDryRun,
        error: 'DATABASE_URL_NOT_SET',
      };
    }
    dbInstance = new Sequelize(rawUrl, {
      dialect: 'postgres',
      logging: false,
    });
  }

  const tx = await dbInstance.transaction();

  try {
    // 3. Find only the specific target setting with row lock
    const [rows]: any = await dbInstance.query(
      `SELECT "key", "value" FROM "SystemSettings"
       WHERE "key" = 'RAZORPAY_KEY_SECRET'
       FOR UPDATE;`,
      { transaction: tx }
    );

    const totalRecordsFound = Array.isArray(rows) ? rows.length : 0;
    let recordsNeedingEncryption = 0;
    let recordsAlreadyEncrypted = 0;
    let recordsUpdated = 0;

    for (const row of rows || []) {
      const rawVal = row.value ? String(row.value).trim() : '';

      if (!rawVal) {
        continue;
      }

      if (isEncrypted(rawVal)) {
        recordsAlreadyEncrypted++;
      } else {
        recordsNeedingEncryption++;

        if (!isDryRun) {
          const ciphertext = encryptSecret(rawVal);
          if (!ciphertext || !isEncrypted(ciphertext)) {
            throw new Error('ENCRYPTION_OPERATION_FAILED: Failed to produce valid ciphertext');
          }

          await dbInstance.query(
            `UPDATE "SystemSettings"
             SET "value" = :ciphertext, "updatedAt" = NOW()
             WHERE "key" = 'RAZORPAY_KEY_SECRET' AND "value" = :oldVal;`,
            {
              replacements: { ciphertext, oldVal: row.value },
              transaction: tx,
            }
          );
          recordsUpdated++;
        }
      }
    }

    if (isDryRun) {
      await tx.rollback();
    } else {
      await tx.commit();
    }

    return {
      success: true,
      totalRecordsFound,
      recordsNeedingEncryption,
      recordsAlreadyEncrypted,
      recordsUpdated,
      skipped: false,
      isDryRun,
    };
  } catch (err: any) {
    await tx.rollback();
    return {
      success: false,
      totalRecordsFound: 0,
      recordsNeedingEncryption: 0,
      recordsAlreadyEncrypted: 0,
      recordsUpdated: 0,
      skipped: true,
      isDryRun,
      error: err?.message || 'MIGRATION_FAILED',
    };
  }
}

// CLI Execution Handler
if (require.main === module) {
  const args = process.argv.slice(2);
  const apply = args.includes('--apply');
  const dryRun = !apply || args.includes('--dry-run');

  console.log('========================================================');
  console.log(` RAZORPAY SECRET MIGRATION UTILITY (${apply ? 'APPLY MODE' : 'DRY RUN MODE'})`);
  console.log('========================================================\n');

  runSecretsMigration({ apply, dryRun })
    .then((result) => {
      console.log('Migration Result Summary:');
      console.log(`- Status: ${result.success ? 'SUCCESS' : 'FAILED'}`);
      console.log(`- Mode: ${result.isDryRun ? 'DRY RUN (No changes made)' : 'APPLIED TO DATABASE'}`);
      console.log(`- Total Records Found: ${result.totalRecordsFound}`);
      console.log(`- Records Needing Encryption: ${result.recordsNeedingEncryption}`);
      console.log(`- Records Already Encrypted: ${result.recordsAlreadyEncrypted}`);
      console.log(`- Records Updated: ${result.recordsUpdated}`);
      if (result.error) {
        console.error(`- Error: ${result.error}`);
      }
      console.log('\nExecution finished safely.');
      process.exit(result.success ? 0 : 1);
    })
    .catch((err) => {
      console.error('Migration aborted unexpectedly:', err?.message);
      process.exit(1);
    });
}

