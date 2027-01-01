export default {
  'operation.glueGetTableTypeMismatch': [
    "GetTable 需要表、视图或指向表或视图的链接。",
    "GetTable requires a table, a view, or a link to one of those objects.",
    "GetTable には、テーブル、ビュー、またはそれらへのリンクが必要です。",
  ],
  'operation.requestObjectMissing': [
    "未采集该请求实际使用的对象。",
    "The object used by this request is missing from the scenario.",
    "リクエストで使用するオブジェクトがシナリオにありません。",
  ],
  'operation.requestEvidenceConflict': [
    "请求证据与场景中的已知事实冲突。",
    "Request evidence conflicts with a known scenario fact.",
    "リクエストの証拠がシナリオの既知の情報と矛盾しています。",
  ],
  'operation.iamIdentityOrResourceMissing': [
    "缺少可用于此 IAM 检查的身份或资源 ARN，或 ARN 超过长度限制。",
    "This IAM check lacks an identity or resource ARN, or the ARN exceeds the length limit.",
    "この IAM チェックに必要なアイデンティティまたはリソース ARN が不明か、ARN が長さの上限を超えています。",
  ],
  'operation.metadataRemoved': [
    "Glue 元数据对象或其祖先已删除。",
    "The Glue metadata object or one of its ancestors was deleted.",
    "Glue メタデータオブジェクトまたはその上位オブジェクトが削除されています。",
  ],
  'operation.metadataUnencrypted': [
    "该元数据对象创建时未加密。",
    "The metadata object was unencrypted when created.",
    "このメタデータオブジェクトは作成時に暗号化されていませんでした。",
  ],
  'operation.metadataServiceKey': [
    "检查对象实际使用的 Glue 服务托管密钥。",
    "Checks the Glue service-managed key used by the object.",
    "オブジェクトが実際に使用する Glue サービスマネージドキーを確認します。",
  ],
  'operation.metadataKeyMissing': [
    "未采集对象实际使用的元数据密钥。",
    "The encryption key used by this metadata object is unknown.",
    "このメタデータオブジェクトが使用する暗号化キーは不明です。",
  ],
  'operation.metadataDecryptionModeMissing': [
    "未采集元数据解密模式。",
    "The metadata decryption mode is unknown.",
    "メタデータの復号モードは不明です。",
  ],
  'operation.metadataDelegationCrossAccount': [
    "检查跨账号 Glue 委托路径。",
    "Checks cross-account Glue delegation.",
    "Glue のクロスアカウント委任を確認します。",
  ],
  'operation.metadataDelegationTrust': [
    "检查 Glue 是否可代入委托解密角色。",
    "Checks whether Glue can assume the delegated decryption role.",
    "Glue が委任された復号ロールを引き受けられるか確認します。",
  ],
  'operation.glueAncestorsMissing': [
    "未采集 Glue 请求所需的祖先对象。",
    "One or more ancestors required by the Glue request are missing.",
    "Glue リクエストに必要な上位オブジェクトの一部が取得されていません。",
  ],
  'operation.glueDeleteDescendantsUnconfirmed': [
    "未确认完整的 Glue 删除后代范围。",
    "The full set of descendants affected by this Glue deletion is unconfirmed.",
    "この Glue 削除操作の対象となる下位オブジェクトの全範囲を確認できません。",
  ],
  'operation.samlLinkUnsupported': [
    "SAML 身份不支持调用资源链接。",
    "SAML identities cannot use resource links.",
    "SAML アイデンティティはリソースリンクを使用できません。",
  ],
  'operation.linkHopLimit': [
    "资源链接最多跟随一跳。",
    "Resource links can be followed for at most one hop.",
    "リソースリンクは 1 段階までたどれます。",
  ],
  'operation.linkTargetMissing': [
    "资源链接目标不存在或未解析。",
    "The resource link target is missing or unresolved.",
    "リソースリンクの参照先が存在しないか、解決されていません。",
  ],
  'operation.sourcePrincipalUnresolved': [
    "无法确定读取源表的身份：请求没有给出 {field}，或它不是场景里的身份。",
    "The identity that reads the source table cannot be determined: the request gives no {field}, or it is not an identity in the scenario.",
    "ソーステーブルを読み取るアイデンティティを特定できません。リクエストに {field} がないか、シナリオ内のアイデンティティではありません。",
  ],
  'operation.linkTargetResolved': [
    "已解析资源链接实际目标。",
    "The resource link target was resolved.",
    "リソースリンクの参照先を解決しました。",
  ],
  'operation.containerCatalogMismatch': [
    "容器内链接须指向同一目标 Catalog。",
    "Links within the container must point to the same target Catalog.",
    "コンテナ内のリンクは同じ参照先 Catalog を指す必要があります。",
  ],
  'operation.databaseLinkFallback': [
    "调用返回可见的库链接自身属性。",
    "The call returns properties of the visible database link.",
    "呼び出しは表示可能なデータベースリンク自体の属性を返します。",
  ],
  'operation.invalidStorageLocation': [
    "S3 位置格式无法识别或超过长度限制。",
    "The S3 location format is unrecognized or exceeds the length limit.",
    "S3 ロケーションの形式を認識できないか、長さの上限を超えています。",
  ],
  'operation.locationRegistrationUnknown': [
    "未确认该位置注册模式。",
    "The location registration mode is unconfirmed.",
    "ロケーションの登録モードを確認できません。",
  ],
  'operation.underRegisteredParent': [
    "新位置在适用的已注册父对象位置下。",
    "The new location is within the applicable registered parent location.",
    "新しいロケーションは、適用される登録済み親ロケーションの配下にあります。",
  ],
  'operation.locationAccessUnconfirmed': [
    "未采集覆盖该位置的 DATA_LOCATION_ACCESS。",
    "DATA_LOCATION_ACCESS covering this location is unconfirmed.",
    "このロケーションに適用される DATA_LOCATION_ACCESS を確認できません。",
  ],
  'operation.searchShareTypeConflict': [
    "SearchTables 的 FEDERATED 参数文档冲突。",
    "The SearchTables documentation conflicts on the FEDERATED parameter.",
    "SearchTables の FEDERATED パラメータについて、ドキュメントの記述が矛盾しています。",
  ],
  'operation.unsupportedResourceShareType': [
    "不支持该 ResourceShareType 参数。",
    "This ResourceShareType parameter is unsupported.",
    "この ResourceShareType パラメータはサポートされていません。",
  ],
  'operation.listShareScope': [
    "先按 ResourceShareType 选对象，再按 API 权限和链接规则过滤。",
    "Selects objects by ResourceShareType, then filters them by API permissions and resource-link rules.",
    "ResourceShareType でオブジェクトを選択し、API の権限とリソースリンクのルールで絞り込みます。",
  ],
  'operation.glueDatabaseMismatch': [
    "目标不属于请求指定的 Glue 数据库。",
    "The target does not belong to the Glue database specified in the request.",
    "対象はリクエストで指定された Glue データベースに属していません。",
  ],
  'operation.glueCatalogMismatch': [
    "目标不属于请求指定的 Glue Catalog。",
    "The target does not belong to the Glue Catalog specified in the request.",
    "対象はリクエストで指定された Glue Catalog に属していません。",
  ],
  'operation.glueLinkCombinationUnsupported': [
    "该 Glue 操作不支持此链接组合。",
    "This Glue operation does not support this combination of resource links.",
    "この Glue 操作では、このリソースリンクの組み合わせはサポートされていません。",
  ],
  'operation.linkedDatabaseMismatch': [
    "所请求对象不在链接目标库内。",
    "The requested object is not in the database targeted by the link.",
    "リクエストされたオブジェクトはリンク先のデータベースにありません。",
  ],
  'operation.glueDoubleLinkUnsupported': [
    "该 Glue 操作不支持同时经过库链接和表链接。",
    "This Glue operation cannot traverse both a database link and a table link.",
    "この Glue 操作では、データベースリンクとテーブルリンクの両方を経由できません。",
  ],
  'operation.glueCreateTargetDeleted': [
    "创建目标或其祖先已删除。",
    "The creation target or one of its ancestors has been deleted.",
    "作成先またはその上位オブジェクトが削除されています。",
  ],
  'operation.datashareCreateTableUnsupported': [
    "Redshift datashare 联邦库不允许新建 Glue 表。",
    "Redshift datashare federated databases do not allow creating Glue tables.",
    "Redshift データ共有のフェデレーティッドデータベースには Glue テーブルを作成できません。",
  ],
  'operation.glueCreatePathUnknown': [
    "未确认该 Glue 创建请求的 LF 或 IAM 路径。",
    "The Lake Formation or IAM path for this Glue create request is unconfirmed.",
    "この Glue 作成リクエストで使用する Lake Formation または IAM の経路を確認できません。",
  ],
  'operation.objectDeleted': [
    "对象或其祖先已删除。",
    "The object or one of its ancestors has been deleted.",
    "オブジェクトまたはその上位オブジェクトが削除されています。",
  ],
  'operation.glueMutationPathUnknown': [
    "未确认该 Glue 修改请求的 LF 或 IAM 路径。",
    "The Lake Formation or IAM path for this Glue change request is unconfirmed.",
    "この Glue 変更リクエストで使用する Lake Formation または IAM の経路を確認できません。",
  ],
  'operation.s3KeyUnknown': [
    "未采集此 S3 请求使用的密钥或无 KMS 加密的事实。",
    "The key used by this S3 request, or evidence that KMS encryption is absent, is missing.",
    "この S3 リクエストが使用するキー、または KMS 暗号化を使用しないことを示す証拠がありません。",
  ],
  'operation.invalidS3ObjectPath': [
    "S3 对象路径格式无法识别或超过长度限制。",
    "The S3 object path format is unrecognized or exceeds the length limit.",
    "S3 オブジェクトパスの形式を認識できないか、長さの上限を超えています。",
  ],
  'operation.engineSameNameLinkRequired': [
    "该引擎请求需要本地同名资源链接。",
    "This engine request requires a local resource link with the same name as its target.",
    "このエンジンのリクエストには、参照先と同じ名前のローカルリソースリンクが必要です。",
  ],
  'operation.viewDatabaseLinkUnconfirmed': [
    "AWS 未说明能否通过库链接查询共享视图。",
    "AWS does not state whether a shared view can be queried through a database link.",
    "共有ビューをデータベースリンク経由でクエリできるかどうかは、AWS のドキュメントに記載されていません。",
  ],
  'operation.engineReadableLinkRequired': [
    "该引擎请求需要可读的本地资源链接。",
    "This engine request requires a readable local resource link.",
    "このエンジンのリクエストには、読み取り可能なローカルリソースリンクが必要です。",
  ],
  'operation.tableMetadataAuthPathUnknown': [
    "未确认该表的 LF 或 IAM 元数据授权路径。",
    "The Lake Formation or IAM path for this table's metadata authorization is unconfirmed.",
    "このテーブルのメタデータを認可する Lake Formation または IAM の経路を確認できません。",
  ],
  'operation.sourceSchemaMissing': [
    "未采集 IAM 路径的源表 schema。",
    "The source table schema required by the IAM path is missing.",
    "IAM 経路で必要となるソーステーブルのスキーマが取得されていません。",
  ],
  'operation.sourceColumnMissing': [
    "查询引用的列不在源表 schema 中。",
    "The query references a column that is not in the source table schema.",
    "クエリがソーステーブルのスキーマにない列を参照しています。",
  ],
  'operation.sourceMetadataUsesIam': [
    "源表元数据使用 Glue IAM 路径。",
    "Source table metadata uses the Glue IAM path.",
    "ソーステーブルのメタデータには Glue IAM の経路を使用します。",
  ],
  'operation.visibleSchemaRequired': [
    "无法用可见 schema 展开星号。",
    "The visible schema is insufficient to expand the wildcard.",
    "表示可能なスキーマからワイルドカードを展開できません。",
  ],
  'operation.columnSelectUnconfirmed': [
    "查询引用的列 {column} 缺少已确认的 SELECT。",
    "SELECT is unconfirmed for the referenced column {column}.",
    "クエリが参照する列 {column} の SELECT を確認できません。",
  ],
  'operation.viewBaseShareRequired': [
    "普通跨账号 Athena 视图要求底表参与当前共享。",
    "A standard cross-account Athena view requires its source tables to be included in the current share.",
    "通常のクロスアカウント Athena ビューでは、参照元テーブルが現在の共有に含まれている必要があります。",
  ],
  'operation.viewTypeUnconfirmed': [
    "未确认视图使用 invoker 或 SECURITY DEFINER。",
    "The view's invoker or SECURITY DEFINER mode is unconfirmed.",
    "ビューが invoker と SECURITY DEFINER のどちらを使用するか確認できません。",
  ],
  'operation.viewDefinerTrust': [
    "检查定义角色信任及服务代入。",
    "Checks the defining role's trust and whether the service can assume it.",
    "定義者ロールの信頼関係と、サービスがそのロールを引き受けられるかを確認します。",
  ],
  'operation.viewEngineCompatibility': [
    "检查引擎和视图方言兼容。",
    "Checks compatibility between the engine and the view dialect.",
    "エンジンとビューの SQL 方言の互換性を確認します。",
  ],
  'operation.viewBasePlanMissing': [
    "未采集视图底表、字段计划或定义角色。",
    "The view's source tables, column plan, or defining role is missing.",
    "ビューの参照元テーブル、参照列の計画、または定義者ロールが取得されていません。",
  ],
  'operation.viewBaseColumnsMissing': [
    "未采集视图访问的底表字段。",
    "The source table columns used by the view are missing.",
    "ビューが使用する参照元テーブルの列が取得されていません。",
  ],
  'operation.glueObjectDeleted': [
    "Glue 对象或其祖先已删除。",
    "The Glue object or one of its ancestors has been deleted.",
    "Glue オブジェクトまたはその上位オブジェクトが削除されています。",
  ],
  'operation.redshiftSourceMissing': [
    "Redshift 源对象不存在，Glue 映射及权限保留。",
    "The Redshift source object is missing. Its Glue mapping and permissions are retained.",
    "Redshift のソースオブジェクトが存在しません。Glue のマッピングと権限は保持されています。",
  ],
  'operation.redshiftSourceLifecycle': [
    "检查 Redshift 源对象及 Glue 映射生命周期。",
    "Checks the lifecycle of the Redshift source object and its Glue mapping.",
    "Redshift ソースオブジェクトと Glue マッピングのライフサイクルを確認します。",
  ],
  'operation.invalidSourcePath': [
    "S3 源对象路径格式无法识别或超过长度限制。",
    "The S3 source object path format is unrecognized or exceeds the length limit.",
    "S3 ソースオブジェクトパスの形式を認識できないか、長さの上限を超えています。",
  ],
  'operation.directS3FiltersUnconfirmed': [
    "执行身份直连 S3，无法由 LF 元数据据此确认行列过滤生效。",
    "The execution identity accesses S3 directly. Lake Formation metadata cannot establish whether row and column filters are applied.",
    "実行アイデンティティは S3 に直接アクセスします。Lake Formation メタデータからは行および列のフィルターが適用されるか確認できません。",
  ],
  'operation.sourceStoragePathUnknown': [
    "未确认源数据实际使用注册角色或执行身份。",
    "It is unconfirmed whether source data is accessed by the registration role or by the execution identity.",
    "ソースデータへのアクセスに登録ロールと実行アイデンティティのどちらが使われるか確認できません。",
  ],
  'operation.athenaFilterVersion': [
    "检查 Athena 版本能否执行适用的行或单元格过滤。",
    "Checks whether this Athena version supports the applicable row or cell filters.",
    "この Athena バージョンで、適用対象の行またはセルのフィルターを実行できるか確認します。",
  ],
  'operation.queryPlanningUnconfirmed': [
    "过滤范围未确认，查询规划前提仍待定。",
    "Query planning requirements remain unresolved because the filter scope is unconfirmed.",
    "フィルターの適用範囲が未確認のため、クエリ計画の前提条件を確定できません。",
  ],
  'operation.registrationRoleTrust': [
    "检查注册角色的 Lake Formation 信任路径。",
    "Checks whether Lake Formation can assume the registration role.",
    "Lake Formation が登録ロールを引き受けられるか確認します。",
  ],
  'operation.viewRangeDefinition': [
    "按已知视图逻辑与适用过滤评价结果，不沿用底表 DCF。",
    "Evaluates the result from the known view definition and applicable filters. Source table data cell filters do not carry over.",
    "既知のビュー定義と適用されるフィルターで結果を評価します。参照元テーブルのデータセルフィルターは引き継ぎません。",
  ],
  'operation.spectrumCrossRegionUnsupported': [
    "Spectrum 不支持在此请求中查询跨区资源链接。",
    "Spectrum does not support querying cross-Region resource links in this request.",
    "このリクエストでは、Spectrum はリージョンをまたぐリソースリンクのクエリをサポートしていません。",
  ],
  'operation.athenaDatashareUnsupported': [
    "Athena 不支持查询 Redshift datashare 联邦映射。",
    "Athena does not support querying Redshift datashare federated mappings.",
    "Athena は Redshift データ共有のフェデレーティッドマッピングに対するクエリをサポートしていません。",
  ],
  'operation.enginePrerequisites': [
    "检查请求的作业模式、版本和其它引擎前提。",
    "Checks the job mode, version, and other engine prerequisites.",
    "ジョブモード、バージョン、その他のエンジンの前提条件を確認します。",
  ],
  'operation.athenaDefaultCatalogMismatch': [
    "指定的默认 Catalog 与 Athena 查询实际使用的 Catalog 不一致。",
    "The specified default Catalog differs from the Catalog used by the Athena query.",
    "指定されたデフォルト Catalog が Athena クエリで実際に使用する Catalog と一致しません。",
  ],
  'operation.athenaWorkgroupRegionMismatch': [
    "工作组 ARN 的区域 {workgroupRegion} 与 Athena 查询区域 {region} 不一致。",
    "The workgroup ARN Region {workgroupRegion} differs from the Athena query Region {region}.",
    "ワークグループ ARN のリージョン {workgroupRegion} が Athena クエリのリージョン {region} と一致しません。",
  ],
  'operation.athenaDefaultCatalogScope': [
    "指定的默认 Catalog 不属于该 Athena 请求的账号和区域。",
    "The specified default Catalog is outside the account and Region of this Athena request.",
    "指定されたデフォルト Catalog は、この Athena リクエストのアカウントまたはリージョンに属していません。",
  ],
  'operation.athenaDefaultDatabaseScope': [
    "指定的数据库不是该 Athena 请求账号、区域和 Catalog 中的 default 库。",
    "The specified database is not the default database in the account, Region, and Catalog of this Athena request.",
    "指定されたデータベースは、この Athena リクエストのアカウント、リージョン、Catalog にある default データベースではありません。",
  ],
  'operation.iamWorkgroupIdentityPropagation': [
    "检查 IAM 工作组的身份传播映射。",
    "Checks identity propagation mapping for the IAM workgroup.",
    "IAM ワークグループの ID 伝播マッピングを確認します。",
  ],
  'operation.identityCenterApplicationAssignment': [
    "检查 IAM Identity Center 应用或工作组分配。",
    "Checks IAM Identity Center application or workgroup assignments.",
    "IAM Identity Center のアプリケーションまたはワークグループへの割り当てを確認します。",
  ],
  'operation.identityCenterTrustedPropagation': [
    "检查可信身份传播。",
    "Checks trusted identity propagation.",
    "信頼できる ID の伝播を確認します。",
  ],
  'operation.identityCenterLakeFormationIntegration': [
    "检查 Lake Formation 的 IAM Identity Center 集成。",
    "Checks the Lake Formation integration with IAM Identity Center.",
    "Lake Formation と IAM Identity Center の統合を確認します。",
  ],
  'operation.identityCenterEntrypoint': [
    "检查调用入口和所在区域。",
    "Checks the call's entry point and Region.",
    "呼び出しのエントリーポイントとリージョンを確認します。",
  ],
  'operation.identityCenterWorkgroupRole': [
    "检查工作组服务角色及信任。",
    "Checks the workgroup service role and its trust relationship.",
    "ワークグループのサービスロールと信頼関係を確認します。",
  ],
  'operation.athenaWorkgroupModeUnknown': [
    "未识别 Athena 工作组身份模式。",
    "The Athena workgroup identity mode is unrecognized.",
    "Athena ワークグループの ID モードを認識できません。",
  ],
  'operation.identityCenterResultAccess': [
    "检查 IAM Identity Center 模式的结果位置和适用 S3 Access Grants。",
    "Checks the result location and applicable S3 Access Grants for IAM Identity Center mode.",
    "IAM Identity Center モードでの結果の保存先と、適用される S3 Access Grants を確認します。",
  ],
  'operation.invalidResultPath': [
    "S3 结果路径格式无法识别或超过长度限制。",
    "The S3 results path format is unrecognized or exceeds the length limit.",
    "S3 の結果パスの形式を認識できないか、長さの上限を超えています。",
  ],
  'operation.athenaResultLocationRegistration': [
    "Athena S3 结果位置不能注册到 Lake Formation。",
    "Athena cannot use a Lake Formation-registered S3 location for results.",
    "Athena の結果保存先に Lake Formation に登録された S3 ロケーションは使用できません。",
  ],
  'operation.athenaManagedResults': [
    "检查托管查询结果配置及相关密钥。",
    "Checks managed query results configuration and associated keys.",
    "マネージドクエリ結果の設定と関連するキーを確認します。",
  ],
  'operation.athenaResultModeMissing': [
    "未采集查询结果存储方式。",
    "The query results storage mode is missing.",
    "クエリ結果の保存方式が取得されていません。",
  ],
  'operation.filePermissionScope': [
    "全表无过滤 SELECT 允许 READ，整表 SUPER 允许 READWRITE。",
    "Unfiltered SELECT on the entire table allows READ. SUPER on the entire table allows READWRITE.",
    "テーブル全体に対するフィルターなしの SELECT では READ が、テーブル全体に対する SUPER では READWRITE が許可されます。",
  ],
  'operation.filePermissionRequired': [
    "文件发证需要全表无过滤 SELECT 或整表 SUPER。",
    "File credentials require unfiltered SELECT or SUPER on the entire table.",
    "ファイル用の認証情報の発行には、テーブル全体に対するフィルターなしの SELECT または SUPER が必要です。",
  ],
  'operation.fileCrossRegionUnsupported': [
    "不支持跨区文件发证。",
    "Cross-Region file credentials are unsupported.",
    "リージョンをまたぐファイル用認証情報の発行はサポートされていません。",
  ],
  'operation.filePrimaryLocationMissing': [
    "未找到与该路径匹配的注册表主位置。",
    "No primary location for a registered table matches this path.",
    "このパスに一致する登録済みテーブルのプライマリロケーションが見つかりません。",
  ],
  'operation.fileLocationConflict': [
    "同一个 S3 主位置对应多张表，无法发证。",
    "Multiple tables use the same primary S3 location, so file credentials cannot be issued.",
    "複数のテーブルが同じ S3 プライマリロケーションを使用しているため、ファイル用認証情報を発行できません。",
  ],
  'operation.fileClosestTableLocation': [
    "使用最接近文件路径的表主位置。",
    "Uses the table's primary location that most closely matches the file path.",
    "ファイルパスに最も近いテーブルのプライマリロケーションを使用します。",
  ],
  'operation.fileTargetMismatch': [
    "请求目标与该 S3 路径对应的表不符。",
    "The request target does not match the table for this S3 path.",
    "リクエストの対象が、この S3 パスに対応するテーブルと一致しません。",
  ],
  'operation.fileSameRegion': [
    "检查文件发证请求和表位于同一区域。",
    "Checks that the file-credential request and the table are in the same Region.",
    "ファイル用認証情報のリクエストとテーブルが同じリージョンにあるか確認します。",
  ],
  'operation.fileLocationRegistration': [
    "检查表主位置的 Lake Formation 注册状态。",
    "Checks Lake Formation registration for the table's primary location.",
    "テーブルのプライマリロケーションが Lake Formation に登録されているか確認します。",
  ],
  'operation.fileOwnerRegistration': [
    "S3 路径必须明确按 bucket 所有者账号注册。",
    "The S3 path must be explicitly registered with the bucket owner's account.",
    "S3 パスは、バケット所有者のアカウントを指定して明示的に登録する必要があります。",
  ],
  'operation.fileFullTableAccess': [
    "检查 Application Integration Full Table Access。",
    "Checks Application Integration Full Table Access.",
    "Application Integration Full Table Access を確認します。",
  ],
  'operation.fileClientSupport': [
    "检查客户端、表格式及作业模式能否使用文件发证。",
    "Checks whether the client, table format, and job mode can use file credentials.",
    "クライアント、テーブル形式、ジョブモードがファイル用認証情報に対応しているか確認します。",
  ],
  'operation.emrDirectS3AccessGrants': [
    "检查未启用 LF 文件发证的实际 S3 Access Grants 路径。",
    "Checks the S3 Access Grants path used when Lake Formation file credentials are disabled.",
    "Lake Formation のファイル用認証情報が無効な場合に使用する S3 Access Grants の経路を確認します。",
  ],
  'operation.emrTableNameAccess': [
    "按表名读取使用该作业的表级访问路径。",
    "Reads by table name use the job's table-level access path.",
    "テーブル名を指定した読み取りには、ジョブのテーブルレベルのアクセス経路が使用されます。",
  ],
  'operation.emrPluginMinVersion': [
    "EMR 的 LF 文件路径插件要求版本 7.13.0 或更高。",
    "The EMR plugin for Lake Formation file-path access requires version 7.13.0 or later.",
    "Lake Formation のファイルパスアクセス用 EMR プラグインには、バージョン 7.13.0 以降が必要です。",
  ],
  'operation.emrPluginVersion': [
    "检查 EMR 版本是否支持 LF 文件路径插件。",
    "Checks whether the EMR version supports the Lake Formation file-path plugin.",
    "この EMR バージョンが Lake Formation のファイルパス用プラグインに対応しているか確認します。",
  ],
  'operation.emrFallbackS3AccessGrants': [
    "LF 拒绝后，检查 S3 Access Grants 是否可提供凭证。",
    "After a Lake Formation denial, checks whether S3 Access Grants can provide credentials.",
    "Lake Formation による拒否の後、S3 Access Grants で認証情報を取得できるか確認します。",
  ],
  'operation.tagExpressionMissing': [
    "未采集完整的 LF-Tag 表达式正文。",
    "The full LF-Tag expression is missing.",
    "LF-Tag 式の本文全体が取得されていません。",
  ],
  'operation.tagExpressionInvalid': [
    "LF-Tag 表达式需要非空的键和值字符串列表。",
    "An LF-Tag expression requires nonempty keys and lists of string values.",
    "LF-Tag 式には、空でないキーと文字列値のリストが必要です。",
  ],
  'operation.tagValueMissing': [
    "未找到此表达式正文的 LF-Tag 键值 {key}={value}。",
    "The LF-Tag pair {key}={value} in the expression was not found.",
    "式に含まれる LF-Tag のキーと値 {key}={value} が見つかりません。",
  ],
  'operation.tagValuePermissionUnconfirmed': [
    "未采集键值 {key}={value} 的 LF 权限。",
    "Lake Formation permissions for {key}={value} are unconfirmed.",
    "{key}={value} に対する Lake Formation の権限を確認できません。",
  ],
  'operation.tagValuePermissionScope': [
    "检查键值 {key}={value} 的标签授权范围。",
    "Checks the grant scope for the tag pair {key}={value}.",
    "タグのキーと値 {key}={value} に対する許可の範囲を確認します。",
  ],
  'operation.expressionRootScopeMismatch': [
    "LF-Tag 表达式请求的根 Catalog、账号或区域不一致。",
    "The root Catalog, account, or Region does not match the LF-Tag expression request.",
    "ルート Catalog、アカウント、またはリージョンが LF-Tag 式のリクエストと一致しません。",
  ],
  'operation.expressionRootPermission': [
    "CREATE_LF_TAG_EXPRESSION 必须在账号和区域的根 Catalog 获得。",
    "CREATE_LF_TAG_EXPRESSION must be granted on the root Catalog of the account and Region.",
    "CREATE_LF_TAG_EXPRESSION は、対象アカウントおよびリージョンのルート Catalog で許可されている必要があります。",
  ],
  'operation.expressionAdmin': [
    "全权数据湖管理员可在本账号创建、更新和删除 LF-Tag 表达式。",
    "Full data lake administrators can create, update and delete LF-Tag expressions in their account.",
    "全権限を持つデータレイク管理者は、自分のアカウントで LF-Tag 式を作成、更新、削除できます。",
  ],
  'operation.rlsAdminPolicy': [
    "全权数据湖管理员可管理本账号的 RLS 策略和附件。",
    "Full data lake administrators can manage RLS policies and attachments in their account.",
    "全権限を持つデータレイク管理者は、自分のアカウントの RLS ポリシーと関連付けを管理できます。",
  ],
  'operation.rlsPolicyCatalogMismatch': [
    "RLS 策略所属的 Catalog 与记录或请求中的 Catalog 不一致。",
    "The RLS policy's Catalog conflicts with the record or request.",
    "RLS ポリシーの Catalog が、レコードまたはリクエストの Catalog と一致しません。",
  ],
  'operation.rlsAttachmentTableRequired': [
    "直接挂载 RLS 策略要求基表及其祖先均未删除。",
    "Attaching an RLS policy directly requires a live base table with live ancestors.",
    "RLS ポリシーを直接アタッチするには、ベーステーブルとすべての上位オブジェクトが存続している必要があります。",
  ],
  'operation.rlsAttachmentSchemaMatches': [
    "策略声明的列与目标表 schema 匹配。",
    "The policy's declared columns match the target table schema.",
    "ポリシーで宣言された列が対象テーブルのスキーマと一致しています。",
  ],
  'operation.rlsReferenceBindingsUnconfirmed': [
    "无法确认策略最终正文的引用表与所提供的 ID 一一对应。",
    "The reference tables in the final policy expression cannot be matched to the supplied IDs.",
    "最終的なポリシー式の参照テーブルと指定された ID の対応関係を確認できません。",
  ],
  'operation.rlsReferenceTableRequirements': [
    "RLS 引用表须为同一 Catalog 下已注册的基表。",
    "An RLS reference table must be a registered base table in the same Catalog.",
    "RLS 参照テーブルは同じ Catalog に登録されているベーステーブルである必要があります。",
  ],
  'operation.udfGovernanceRequired': [
    "调用需要 Lake Formation 治理的函数对象。",
    "The call requires a function governed by Lake Formation.",
    "この呼び出しには Lake Formation で管理される関数が必要です。",
  ],
  'operation.udfEngineSupport': [
    "检查该平台版本及 Lake Formation 作业模式对 governed UDF 的支持。",
    "Checks whether the platform version and Lake Formation job mode support governed UDFs.",
    "プラットフォームのバージョンと Lake Formation ジョブモードがガバナンス対象の UDF に対応しているか確認します。",
  ],
  'operation.udfDeclaredArn': [
    "检查作业声明与 SQL 使用的函数 ARN。",
    "Checks the function ARN declared by the job and used by the SQL.",
    "ジョブで宣言され、SQL で使用される関数 ARN を確認します。",
  ],
  'operation.udfEc2ApprovedArn': [
    "检查 EMR EC2 集群配置批准的函数 ARN。",
    "Checks the function ARN approved by the EMR EC2 cluster configuration.",
    "EMR EC2 クラスターの設定で承認された関数 ARN を確認します。",
  ],
  'operation.udfRamShareUnsupported': [
    "Governed UDF 不支持经 RAM 跨账号共享。",
    "Governed UDFs do not support cross-account sharing through RAM.",
    "ガバナンス対象の UDF は、RAM を介したクロスアカウント共有に対応していません。",
  ],
  'operation.udfEmrCrossAccountGrant': [
    "检查实际的 EMR 跨账号授权路径。",
    "Checks the EMR cross-account grant path used by the job.",
    "ジョブが使用する EMR のクロスアカウント許可の経路を確認します。",
  ],
  'operation.udfExecuteObserved': [
    "检查消费运行角色在生产方函数上的已观测 EXECUTE。",
    "Checks observed EXECUTE for the consumer runtime role on the producer function.",
    "コンシューマーの実行ロールによるプロデューサー関数の EXECUTE の確認結果を検証します。",
  ],
  'operation.udfArtifactAccess': [
    "检查该作业是否可以装载治理函数代码和相关凭证。",
    "Checks whether the job can load the governed function code and associated credentials.",
    "ジョブがガバナンス対象の関数コードと関連する認証情報を読み込めるか確認します。",
  ],
  'operation.grantRamPrerequisites': [
    "检查共享方式适用的 RAM、Glue 权限与资源策略。",
    "Checks RAM and Glue permissions and resource policies applicable to the sharing mechanism.",
    "共有方式に適用される RAM と Glue の権限、およびリソースポリシーを確認します。",
  ],
  'operation.operationUnmodeled': [
    "未内置操作 {operation}，请提供该请求的已解析条件。",
    "Operation {operation} is not modeled. Provide resolved conditions for this request.",
    "操作 {operation} はモデル化されていません。このリクエストについて判定済みの条件を指定してください。",
  ],
};
