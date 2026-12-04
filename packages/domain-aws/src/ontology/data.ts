/** Data and messaging types: S3 bucket, RDS DB instance, SQS queue, DynamoDB table. */
import { z } from 'zod';
import { crud, custom, defineType, rel, tagList } from './build';

const ALL = ['create', 'read', 'update', 'delete', 'list'] as const;
const LAMBDA = 'AWS::Lambda::Function';

export const s3Bucket = defineType({
  cfnType: 'AWS::S3::Bucket',
  service: 'Amazon S3',
  name: 'S3 bucket',
  assetId: 's3:bucket',
  family: 'storage',
  scope: 'region',
  containers: ['AWS::Region'],
  identifier: ['BucketName'],
  handlers: ALL,
  createSchema: z.object({
    BucketName: z
      .string()
      .regex(/^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/, 'Use 3 to 63 lowercase letters, numbers, dots or hyphens, starting and ending with a letter or number')
      .describe('Bucket name (unique across all of AWS)'),
    VersioningConfiguration: z.object({ Status: z.enum(['Enabled', 'Suspended']).describe('Versioning') }).optional().describe('Versioning'),
    BucketEncryption: z
      .object({
        ServerSideEncryptionConfiguration: z
          .array(z.object({ ServerSideEncryptionByDefault: z.object({ SSEAlgorithm: z.enum(['AES256', 'aws:kms']).describe('Encryption') }).describe('Default encryption') }))
          .min(1, 'Choose an encryption algorithm')
          .describe('Encryption rules'),
      })
      .optional()
      .describe('Default encryption'),
    Tags: tagList,
  }),
  updatableProps: ['VersioningConfiguration', 'BucketEncryption', 'NotificationConfiguration', 'Tags', 'PublicAccessBlockConfiguration'],
  lifecycle: ['creating', 'available', 'updating', 'deleting', 'deleted', 'failed'],
  operations: [
    ...crud({
      noun: 'bucket',
      handlers: ALL,
      updateReversible: false,
      updateNote: 'Once versioning is enabled it can only be suspended, never removed.',
      deleteNote: 'A bucket must be empty before it can be deleted. Objects are not removed for you.',
    }),
    custom({
      id: 'connect-trigger',
      label: 'Connect trigger to a Lambda function',
      api: 's3:PutBucketNotificationConfiguration',
      permissions: ['s3:PutBucketNotification', 's3:GetBucketNotification', 'lambda:AddPermission', 'lambda:GetPolicy'],
      reversible: true,
      note: 'Needs two calls: S3 must be allowed to invoke the function (lambda:AddPermission), then the bucket notification is set. Cloud Control would replace the whole notification block.',
    }),
  ],
  relations: [rel('triggers', 'triggers', [LAMBDA], 'NotificationConfiguration.LambdaConfigurations', 'invocation', true)],
  cost: { model: 'usage', defaultMonthlyUsd: 1 },
});

export const rdsInstance = defineType({
  cfnType: 'AWS::RDS::DBInstance',
  service: 'Amazon RDS',
  name: 'DB instance',
  assetId: 'rds:db-instance',
  family: 'database',
  scope: 'subnet',
  containers: ['AWS::EC2::Subnet'],
  identifier: ['DBInstanceIdentifier'],
  handlers: ALL,
  createSchema: z.object({
    DBInstanceIdentifier: z
      .string()
      .regex(/^[a-zA-Z][a-zA-Z0-9-]{0,62}$/, 'Start with a letter, then use letters, numbers or hyphens (up to 63 characters)')
      .describe('DB instance identifier'),
    DBInstanceClass: z.string().regex(/^db\./, 'Enter a DB instance class such as db.t3.micro').default('db.t3.micro').describe('DB instance class'),
    Engine: z.enum(['postgres', 'mysql', 'mariadb'], 'Choose an engine').describe('Engine'),
    AllocatedStorage: z.number().int('Use a whole number').min(20, 'Allocate at least 20 GiB').max(65536).default(20).describe('Storage (GiB)'),
    MasterUsername: z.string().min(1, 'Enter a master user name').describe('Master user name'),
    MasterUserPassword: z.string().min(8, 'The password needs at least 8 characters').describe('Master password'),
    MultiAZ: z.boolean().default(false).describe('Multi-AZ deployment'),
    BackupRetentionPeriod: z.number().int('Use a whole number').min(0, 'Use 0 to 35 days').max(35, 'Use 0 to 35 days').default(7).describe('Backup retention (days)'),
    DBSubnetGroupName: z.string().min(1, 'Choose a DB subnet group').describe('DB subnet group'),
    Tags: tagList,
  }),
  updatableProps: ['DBInstanceClass', 'MultiAZ', 'BackupRetentionPeriod', 'AllocatedStorage', 'MasterUserPassword', 'Tags', 'DeletionProtection'],
  lifecycle: ['creating', 'available', 'updating', 'degraded', 'stopping', 'stopped', 'deleting', 'deleted', 'failed'],
  operations: crud({
    noun: 'DB instance',
    handlers: ALL,
    updateNote: 'A class change or a Multi-AZ change can cause a short outage while the instance is modified. Storage can grow but not shrink.',
    deleteNote: 'Deleting without a final snapshot destroys the data. Keeping a snapshot depends on DeletionPolicy/SkipFinalSnapshot, which the sandbox treats as "no snapshot".',
  }),
  relations: [rel('placed-in', 'is in subnet', ['AWS::EC2::Subnet'], 'DBSubnetGroupName', 'containment')],
  cost: { model: 'hourly', defaultMonthlyUsd: 12.41 },
});

export const sqsQueue = defineType({
  cfnType: 'AWS::SQS::Queue',
  service: 'Amazon SQS',
  name: 'SQS queue',
  assetId: 'sqs:queue',
  family: 'compute',
  scope: 'region',
  containers: ['AWS::Region'],
  identifier: ['QueueUrl'],
  handlers: ALL,
  createSchema: z.object({
    QueueName: z.string().regex(/^[a-zA-Z0-9_-]{1,80}(\.fifo)?$/, 'Use 1 to 80 letters, numbers, hyphens or underscores').describe('Queue name'),
    FifoQueue: z.boolean().default(false).describe('FIFO queue (the name must then end in .fifo)'),
    VisibilityTimeout: z.number().int('Use a whole number').min(0, 'Use 0 to 43200 seconds').max(43200, 'Use 0 to 43200 seconds').default(30).describe('Visibility timeout (seconds)'),
    Tags: tagList,
  }),
  updatableProps: ['VisibilityTimeout', 'MessageRetentionPeriod', 'RedrivePolicy', 'Tags'],
  lifecycle: ['creating', 'available', 'updating', 'deleting', 'deleted', 'failed'],
  operations: crud({
    noun: 'queue',
    handlers: ALL,
    deleteNote: 'Messages in the queue are lost.',
  }),
  relations: [rel('invokes', 'delivers messages to', [LAMBDA], 'an AWS::Lambda::EventSourceMapping that names this queue', 'invocation', true)],
  cost: { model: 'usage', defaultMonthlyUsd: 0 },
});

export const dynamoTable = defineType({
  cfnType: 'AWS::DynamoDB::Table',
  service: 'Amazon DynamoDB',
  name: 'DynamoDB table',
  assetId: 'dynamodb:table',
  family: 'database',
  scope: 'region',
  containers: ['AWS::Region'],
  identifier: ['TableName'],
  handlers: ALL,
  createSchema: z.object({
    TableName: z.string().regex(/^[a-zA-Z0-9_.-]{3,255}$/, 'Use 3 to 255 letters, numbers, dots, hyphens or underscores').describe('Table name'),
    AttributeDefinitions: z
      .array(z.object({ AttributeName: z.string().min(1, 'Enter the attribute name').describe('Attribute name'), AttributeType: z.enum(['S', 'N', 'B']).describe('Type (S text, N number, B binary)') }))
      .min(1, 'Define at least the key attribute')
      .describe('Key attributes'),
    KeySchema: z
      .array(z.object({ AttributeName: z.string().min(1, 'Enter the attribute name').describe('Attribute name'), KeyType: z.enum(['HASH', 'RANGE']).describe('Key type (HASH = partition key, RANGE = sort key)') }))
      .min(1, 'Give the table a partition key')
      .describe('Primary key'),
    BillingMode: z.enum(['PAY_PER_REQUEST', 'PROVISIONED']).default('PAY_PER_REQUEST').describe('Capacity mode'),
    Tags: tagList,
  }),
  updatableProps: ['BillingMode', 'ProvisionedThroughput', 'StreamSpecification', 'DeletionProtectionEnabled', 'Tags'],
  lifecycle: ['creating', 'available', 'updating', 'deleting', 'deleted', 'failed'],
  operations: crud({
    noun: 'table',
    handlers: ALL,
    deleteNote: 'All items are deleted with the table.',
  }),
  relations: [rel('invokes', 'streams changes to', [LAMBDA], 'an AWS::Lambda::EventSourceMapping that names this table stream', 'invocation', true)],
  cost: { model: 'usage', defaultMonthlyUsd: 0 },
});
