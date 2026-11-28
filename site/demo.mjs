const scope = { account: '111122223333', region: 'ap-northeast-1' };
const glueArn = `arn:aws:glue:${scope.region}:${scope.account}:`;
const workgroupArn = `arn:aws:athena:${scope.region}:${scope.account}:workgroup/synthetic`;
const allowed = [
  ...['catalog', 'database/retail', 'table/retail/orders'].map(name => ['glue:GetTable', glueArn + name]),
  ...['catalog', 'database/default'].map(name => ['glue:GetDatabase', glueArn + name]),
  ['athena:StartQueryExecution', workgroupArn, 'startQuery'],
  ['lakeformation:GetDataAccess', '*', 'getDataAccess'],
  ...['StartQueryPlanning', 'GetQueryState', 'GetWorkUnits', 'GetWorkUnitResults'].map(action =>
    ['lakeformation:' + action, '*', 'queryPlanning']),
  ['s3:GetObject', 'arn:aws:s3:::synthetic-retail/orders', 'registrationStorage'],
];

export const demoQuery = {
  principalId: 'analyst', region: scope.region,
  operation: {
    type: 'AthenaSelect', targetId: 'orders', columns: ['id', 'total'], engineVersion: 3,
    workgroupMode: 'iam', workgroupArn, resultMode: 'managed', defaultDatabaseId: 'default',
    evidence: { resultConfiguration: { id: 'demo-managed-results', status: 'allow' } },
  },
};

export const demoSnapshot = {
  schemaVersion: 1,
  resources: [
    { ...scope, id: 'catalog', name: 'AwsDataCatalog', type: 'catalog', encryption: { type: 'none' } },
    { ...scope, id: 'retail', name: 'retail', type: 'database', parentId: 'catalog', tags: { department: 'sales' }, encryption: { type: 'none' } },
    {
      ...scope, id: 'orders', name: 'orders', type: 'table', parentId: 'retail', catalogId: 'catalog',
      location: 's3://synthetic-retail/orders/', registration: 'lf', locationId: 'retail-s3',
      format: 'hive', encryption: { type: 'none' },
      columns: [
        { name: 'id', type: 'bigint' },
        { name: 'region', type: 'string' },
        { name: 'total', type: 'decimal(10,2)' },
        { name: 'customer_email', type: 'string', tags: { department: 'restricted' } },
      ],
    },
    {
      ...scope, id: 'products', name: 'products', type: 'table', parentId: 'retail', catalogId: 'catalog',
      location: 's3://synthetic-retail/products/', registration: 'lf', locationId: 'retail-s3',
      encryption: { type: 'none' }, tags: { category: 'public' },
      columns: [{ name: 'sku', type: 'string' }, { name: 'price', type: 'decimal(10,2)' }],
    },
    { ...scope, id: 'default', name: 'default', type: 'database', parentId: 'catalog', encryption: { type: 'none' } },
  ],
  principals: [
    { id: 'analyst', name: 'RetailAnalyst', account: scope.account, type: 'iamRole', arn: 'arn:aws:iam::111122223333:role/RetailAnalyst' },
    { id: 'auditor', name: 'Auditor', account: scope.account, type: 'iamRole', arn: 'arn:aws:iam::111122223333:role/Auditor' },
  ],
  grants: [
    { id: 'g-orders-id', principalId: 'analyst', selector: { type: 'named', resourceId: 'orders' }, permissions: ['SELECT'], columns: { include: ['id', 'region'] } },
    { id: 'g-orders-totals', principalId: 'analyst', selector: { type: 'named', resourceId: 'orders' }, permissions: ['SELECT'], filterId: 'us-totals' },
    { id: 'g-products-tag', principalId: 'analyst', selector: { type: 'tagPolicy', catalogId: 'catalog', resourceType: 'table', expressionId: 'public-sales' }, permissions: ['SELECT'] },
    { id: 'g-audit', principalId: 'auditor', selector: { type: 'allTables', databaseId: 'retail' }, permissions: ['DESCRIBE'] },
    { id: 'g-default', principalId: 'analyst', selector: { type: 'named', resourceId: 'default' }, permissions: ['DESCRIBE'] },
  ],
  filters: [{ id: 'us-totals', tableId: 'orders', columns: { include: ['total'] }, predicate: "region = 'US'" }],
  expressions: [{ ...scope, id: 'public-sales', name: 'public-sales', catalogId: 'catalog', expression: { department: ['sales'], category: ['public'] } }],
  optIns: [],
  shares: [],
  locations: [{
    ...scope, id: 'retail-s3', name: 's3://synthetic-retail/', prefix: 's3://synthetic-retail/',
    mode: 'lf', ownerRegistered: true, registrationRoleId: 'analyst',
    registrationCatalogId: 'catalog', encrypted: false, roleTrust: true,
  }],
  rlsPolicies: [],
  rlsAttachments: [],
  iam: allowed.map(([action, resource, scope], index) => ({
    id: 'demo-iam-' + (index + 1), principalId: 'analyst', action, resource,
    ...(scope ? { scope } : {}), status: 'allow',
  })),
  samples: {
    orders: [
      { id: '9007199254740992', region: 'US', total: '154.00', customer_email: 'sample1@example.invalid' },
      { id: '9007199254740993', region: 'JP', total: '82.35', customer_email: 'sample2@example.invalid' },
    ],
  },
  completeness: { grants: 'complete', resources: 'complete', principals: 'complete', rlsAttachments: 'complete', optIns: 'complete' },
};
