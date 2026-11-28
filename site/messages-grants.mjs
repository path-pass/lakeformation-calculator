export default {
  "grant.tagExpressionScope": [
    "未采集有效的 LF-Tag 表达式正文或其所属账号。",
    "A valid LF-Tag expression or its owning account was not captured.",
    "有効な LF-Tag 式の内容または所有アカウントが記録されていません。",
  ],
  "grant.invalidTagAssignment": [
    "表达式引用了不合法的 LF-Tag 赋值。",
    "The expression references an invalid LF-Tag assignment.",
    "式が無効な LF-Tag の割り当てを参照しています。",
  ],
  "grant.partialTagAssignments": [
    "相关 LF-Tag 赋值未完整采集。",
    "Relevant LF-Tag assignments were only partially captured.",
    "関連する LF-Tag の割り当てが一部しか記録されていません。",
  ],
  "grant.missingTagColumns": [
    "未采集表列，无法检查有效标签覆盖。",
    "The table columns were not captured, so effective tag coverage cannot be checked.",
    "テーブルの列が記録されていないため、有効なタグの適用範囲を確認できません。",
  ],
  "grant.ambiguousTagRegion": [
    "此账号有多个 Region，标签授权未注明所属 Region。",
    "The account has multiple Regions and the tag grant does not specify one.",
    "アカウントに複数のリージョンがあり、タグ付与のリージョンが指定されていません。",
  ],
  "grant.tagExpressionMatched": [
    "根据数据库、表和列的有效 LF-Tag 匹配表达式。",
    "Match the expression against effective LF-Tags on the database, table, and columns.",
    "データベース、テーブル、列の有効な LF-Tag に照らして式を評価します。",
  ],
  "grant.unsupportedIdentityCenterAbac": [
    "Identity Center 身份不适用 Lake Formation 的 ABAC 属性。",
    "Lake Formation ABAC attributes do not apply to Identity Center identities.",
    "Lake Formation の ABAC 属性は Identity Center アイデンティティに適用されません。",
  ],
  "grant.observedCondition": [
    "使用此请求已记录的条件判断。",
    "Use the recorded condition decision for this request.",
    "このリクエストについて記録された条件の判定を使用します。",
  ],
  "grant.missingAttributeCondition": [
    "未采集属性条件。",
    "The attribute condition was not captured.",
    "属性条件が記録されていません。",
  ],
  "grant.checkAttribute": [
    "检查生效的 IAM 身份或会话属性 {key}。",
    "Check effective IAM identity or session attribute {key}.",
    "有効な IAM アイデンティティまたはセッションの属性 {key} を確認します。",
  ],
  "grant.missingOrganizationMembership": [
    "未采集此账号的组织或 OU 成员关系。",
    "The account’s organization or OU membership was not captured.",
    "このアカウントが属する組織または OU が記録されていません。",
  ],
  "grant.missingGroupMembership": [
    "未采集选定身份的有效组成员关系。",
    "Effective group membership for the selected identity was not captured.",
    "選択したアイデンティティの有効なグループメンバーシップが記録されていません。",
  ],
  "grant.principalMatched": [
    "匹配选定身份、已知组或适用账号范围。",
    "The selected identity, a known group, or an applicable account matched.",
    "選択したアイデンティティ、既知のグループ、または対象アカウントに一致しました。",
  ],
  "grant.checkIdentityMapping": [
    "检查身份集成及请求身份映射。",
    "Check identity integration and request identity mapping.",
    "ID 統合とリクエストの ID マッピングを確認します。",
  ],
  "grant.missingColumnDefinitions": [
    "未采集列定义，无法解析列过滤。",
    "Column definitions were not captured, so column filtering cannot be resolved.",
    "列の定義が記録されていないため、列フィルターを解決できません。",
  ],
  "grant.invalidColumnFilter": [
    "列过滤引用可能无效、存在歧义、超出嵌套限制或排除了分区键。",
    "A column filter reference is invalid or ambiguous, exceeds the nesting limit, or excludes a partition key.",
    "列フィルターの参照が無効または曖昧です。ネストの上限超過やパーティションキーの除外もこの判定に含まれます。",
  ],
  "grant.columnFilterApplied": [
    "根据列包含或排除清单确定可见范围。",
    "The column include or exclude list determines the visible columns.",
    "列の包含リストまたは除外リストで表示できる列を決定します。",
  ],
  "grant.glueManagedKeyBlocksShare": [
    "该对象仍由 Glue 服务托管密钥加密，无法跨账号共享。",
    "This object is encrypted with a Glue service managed key and cannot be shared across accounts.",
    "このオブジェクトは Glue サービス管理キーで暗号化されているため、クロスアカウントで共有できません。",
  ],
  "grant.shareRequiresRevokingIamAllowedPrincipals": [
    "采用普通 LF 注册的资源必须撤销 IAMAllowedPrincipals 授权后才能跨账号共享。",
    "Resources in standard Lake Formation registration mode require revoking IAMAllowedPrincipals before cross-account sharing.",
    "標準の Lake Formation 登録モードのリソースをクロスアカウントで共有するには、IAMAllowedPrincipals の許可を取り消す必要があります。",
  ],
  "grant.crossAccountGrantUnsupported": [
    "此资源类型、权限或受让身份类型不允许跨账号授权。",
    "This resource type, permission, or recipient type cannot be granted across accounts.",
    "このリソースタイプ、許可、または受け手の種類ではクロスアカウント付与ができません。",
  ],
  "grant.aggregateShareRequiresOption": [
    "向账号、组织或 OU 共享需要相应的 grant option。",
    "Sharing with an account, organization, or OU requires the corresponding grant option.",
    "アカウント、組織、または OU との共有には、該当する付与オプションが必要です。",
  ],
  "grant.locationRegrantCatalog": [
    "转授位置权限时必须使用注册所有者的 Catalog ID。",
    "Regranting location access requires the registration owner’s Catalog ID.",
    "ロケーションへのアクセスを再付与するには、登録所有者の Catalog ID が必要です。",
  ],
  "grant.locationRegrantByRecipient": [
    "跨账号位置权限须由接收账号转授。",
    "Cross-account location access must be regranted by the recipient account.",
    "クロスアカウントのロケーションアクセスは、受信側アカウントが再付与する必要があります。",
  ],
  "grant.locationAccessNoRam": [
    "位置授权按注册者的 Catalog 匹配，无须 RAM。",
    "Location access is matched to the registration owner’s Catalog and does not require RAM.",
    "ロケーションアクセスは登録所有者の Catalog に照らして判定され、RAM は不要です。",
  ],
  "grant.governedUdfRamUnsupported": [
    "Governed UDF 不支持经 RAM 跨账号共享。",
    "Governed UDFs cannot be shared across accounts through RAM.",
    "ガバナンス対象の UDF は RAM を通じてクロスアカウントで共有できません。",
  ],
  "grant.externalPrincipalOptionUnsupported": [
    "直接授予外部身份的权限不能带 grant option。",
    "A grant directly to an external identity cannot include the grant option.",
    "外部アイデンティティに直接付与する場合、付与オプションを含めることはできません。",
  ],
  "grant.emrUdfPathUnverified": [
    "未确认 governed UDF 的跨账号 EMR EXECUTE 授权路径。",
    "The cross-account EMR EXECUTE path for this governed UDF was not verified.",
    "このガバナンス対象 UDF のクロスアカウント EMR EXECUTE 経路が確認されていません。",
  ],
  "grant.observedEmrUdfExecute": [
    "已观测到 EMR 跨账号 UDF EXECUTE 授权。作业前提需另行检查。",
    "An EMR cross-account UDF EXECUTE grant was observed. The job prerequisites must be checked separately.",
    "EMR のクロスアカウント UDF EXECUTE 付与は確認済みです。ジョブの前提条件は別途確認が必要です。",
  ],
  "grant.observedExternalGrant": [
    "已观测到此跨账号授权生效。",
    "This cross-account grant was observed to be active.",
    "このクロスアカウント付与が有効であることが確認されています。",
  ],
  "grant.noShareInCompleteSnapshot": [
    "共享记录已完整采集，未找到适用共享。",
    "The complete set of share records contains no applicable share.",
    "共有レコードはすべて記録されていますが、該当する共有がありません。",
  ],
  "fact.shareStateUnknown": [
    "未采集共享可用性或接受状态。",
    "Share availability or acceptance status was not captured.",
    "共有の利用可否または承認ステータスが記録されていません。",
  ],
  "grant.missingDataFilter": [
    "未采集授权引用的数据过滤器。",
    "The data filter referenced by the grant was not captured.",
    "付与が参照するデータフィルターが記録されていません。",
  ],
  "grant.filterTargetMismatch": [
    "此数据过滤器不适用于该资源或资源类型。",
    "This data filter does not apply to the resource or resource type.",
    "このデータフィルターは対象リソースまたはリソースタイプに適用されません。",
  ],
  "grant.cellFilterUnsupported": [
    "此联邦映射或嵌套列不支持单元格过滤。",
    "This federated mapping or nested column does not support cell filtering.",
    "このフェデレーションマッピングまたはネストされた列は、セルフィルタリングをサポートしていません。",
  ],
  "grant.checkGrantActive": [
    "检查命名对象或选择器以及授权是否仍有效。",
    "Check whether the named object or selector and the grant are still active.",
    "名前付きオブジェクトまたはセレクターと、付与が現在も有効か確認します。",
  ],
  "grant.filteredGrantOnlyNamedSelect": [
    "列或数据过滤器选择器仅用于命名表的 SELECT。",
    "Column or data filter selectors apply only to SELECT on a named table.",
    "列またはデータフィルターのセレクターは、名前付きテーブルの SELECT にのみ適用されます。",
  ],
  "grant.missingActiveUpstreamGrant": [
    "该授权缺少可用的上游授权记录。",
    "The grant has no usable upstream grant record.",
    "この付与には利用可能な上流の付与レコードがありません。",
  ],
  "grant.upstreamGrantCycle": [
    "上游授权形成循环引用。",
    "The upstream grants form a cycle.",
    "上流の付与が循環参照しています。",
  ],
  "grant.upstreamGrantScopeMismatch": [
    "上游授权不涵盖此资源、权限或接收账号身份。",
    "The upstream grant does not cover this resource, permission, or recipient-account identity.",
    "上流の付与は、このリソース、許可、または受信側アカウントのアイデンティティを対象としていません。",
  ],
  "grant.noUpstreamColumnOverlap": [
    "列授权与上游范围没有重叠。",
    "The granted columns do not overlap with the upstream scope.",
    "許可された列と上流の範囲に重複がありません。",
  ],
  "grant.datashareCombinedCellFilterUnsupported": [
    "联邦 datashare 不支持合并后的单元格过滤。",
    "The federated datashare does not support the combined cell filter.",
    "フェデレーション datashare は、組み合わせたセルフィルターをサポートしていません。",
  ],
  "grant.noGrantOption": [
    "此授权没有适用的 grant option。",
    "This grant has no applicable grant option.",
    "この付与には適用可能な付与オプションがありません。",
  ],
  "grant.excludedColumnGrantOption": [
    "列排除清单不能带 grant option。",
    "A column exclude list cannot include the grant option.",
    "列の除外リストに付与オプションを含めることはできません。",
  ],
  "grant.columnGrantOptionConflict": [
    "AWS 文档对含列包含清单的 grant option 说明不一致。",
    "AWS documentation conflicts on the grant option for a column include list.",
    "列の包含リストに対する付与オプションについて、AWS のドキュメントに矛盾があります。",
  ],
  "grant.grantOptionScope": [
    "此授权包含该权限及其可转授范围。",
    "This grant includes the permission and its regrantable scope.",
    "この付与には許可と、それを再付与できる範囲が含まれています。",
  ],
  "grant.tableColumnPermissionConflict": [
    "命名部分列 SELECT 与整表 DESCRIBE 或表修改权限不兼容。",
    "A named partial-column SELECT is incompatible with whole-table DESCRIBE or table modification permissions.",
    "名前付きテーブルの一部の列への SELECT は、テーブル全体への DESCRIBE またはテーブル変更の許可と互換性がありません。",
  ],
  "grant.datashareIamAllowedPrincipalsDisabled": [
    "Redshift datashare 联邦表不支持 IAMAllowedPrincipals。冲突记录不能启用 IAM 兼容路径。",
    "Redshift datashare federated tables do not support IAMAllowedPrincipals. The conflicting record cannot enable the IAM compatibility path.",
    "Redshift datashare のフェデレーションテーブルは IAMAllowedPrincipals をサポートしていません。矛盾するレコードでは IAM 互換パスを有効にできません。",
  ],
  "grant.iamAllowedPrincipalsFound": [
    "此资源存在 IAMAllowedPrincipals Super 兼容授权。",
    "This resource has an IAMAllowedPrincipals Super compatibility grant.",
    "このリソースには IAMAllowedPrincipals の Super 互換許可があります。",
  ],
  "grant.iamAllowedPrincipalsUnverified": [
    "未找到适用的 IAMAllowedPrincipals Super 兼容授权。",
    "No applicable IAMAllowedPrincipals Super compatibility grant was found.",
    "適用可能な IAMAllowedPrincipals の Super 互換許可は見つかりませんでした。",
  ],
  "grant.crossAccountWildcardDatabaseOptIn": [
    "跨账号 All Tables 需要对相应的数据库启用 opt-in。",
    "Cross-account All Tables requires opt-in on the corresponding database.",
    "クロスアカウントの All Tables には、対応するデータベースへのオプトインが必要です。",
  ],
  "grant.optInMatched": [
    "匹配显式 opt-in 或基于属性的 opt-in。",
    "An explicit or attribute-based opt-in matched.",
    "明示的または属性ベースのオプトインに一致しました。",
  ],
  "grant.dataZoneProjectOptIn": [
    "AmazonDataZoneProject 标签使身份对 Catalog 资源启用 opt-in。",
    "The AmazonDataZoneProject tag opts the identity in for Catalog resources.",
    "AmazonDataZoneProject タグにより、アイデンティティが Catalog リソースにオプトインします。",
  ],
  "grant.noOptIn": [
    "未找到适用的 opt-in。",
    "No applicable opt-in was found.",
    "適用可能なオプトインは見つかりませんでした。",
  ],
  "grant.iamAllowedPrincipalsRegistrationConflict": [
    "普通 LF 注册仍保留 IAMAllowedPrincipals Super，兼容路径的证据冲突。",
    "Standard Lake Formation registration still has IAMAllowedPrincipals Super, so the compatibility path evidence conflicts.",
    "標準の Lake Formation 登録に IAMAllowedPrincipals の Super が残っているため、互換パスの証拠が矛盾しています。",
  ],
  "grant.allTablesDatabaseDescribe": [
    "本账号的 All Tables 授权为数据库派生 DESCRIBE。",
    "The same-account All Tables grant implies DESCRIBE on the database.",
    "同一アカウント内の All Tables 付与により、データベースへの DESCRIBE が暗黙的に許可されます。",
  ],
  "grant.tooManyEffectiveDataFilters": [
    "同一身份和表的有效数据过滤器超过 100 个，场景未注明哪些生效。",
    "More than 100 data filters apply to this identity and table, and the scenario does not identify which are active.",
    "このアイデンティティとテーブルに対して 100 を超えるデータフィルターがあり、どれが有効かシナリオに記録されていません。",
  ],
  "grant.creatorImplicitPermissions": [
    "对象创建者保留对此对象的隐含权限。",
    "The creator retains implicit permissions on the object.",
    "作成者はオブジェクトへの暗黙的な許可を保持します。",
  ],
  "grant.recipientAdminCreateTablePermissions": [
    "接收账号的管理员通过账号级 CREATE_TABLE 获得新表权限。",
    "The recipient account’s administrators gain permissions on the new table through account-level CREATE_TABLE.",
    "受信側アカウントの管理者は、アカウントレベルの CREATE_TABLE を通じて新しいテーブルへの許可を得ます。",
  ],
  "grant.recipientAdminCreationUnverified": [
    "仅有直接授权或建表来源不完整，无法确认接收账号管理员的新表权限。",
    "A direct grant or incomplete creation history cannot verify the recipient administrators’ permissions on the new table.",
    "直接付与または不完全な作成履歴だけでは、受信側の管理者が新しいテーブルへの許可を持つか確認できません。",
  ],
  "grant.adminTimingMissing": [
    "未采集数据库创建或管理员任命时间。",
    "The database creation or administrator appointment time was not captured.",
    "データベースの作成時刻または管理者の任命時刻が記録されていません。",
  ],
  "grant.lateAdminDescribeConflict": [
    "AWS 文档对后来获任的 Data Lake 管理员是否隐含 DESCRIBE 的说明不一致。",
    "AWS documentation conflicts on implicit DESCRIBE for data lake administrators appointed after database creation.",
    "データベース作成後に任命されたデータレイク管理者への暗黙的な DESCRIBE について、AWS のドキュメントに矛盾があります。",
  ],
  "grant.adminMetadataAccess": [
    "本账号的数据湖管理员有权查看元数据。",
    "The account’s data lake administrator has metadata access.",
    "このアカウントのデータレイク管理者はメタデータを参照できます。",
  ],
  "grant.adminCreateDatabase": [
    "数据湖管理员可以创建数据库。",
    "The data lake administrator can create databases.",
    "データレイク管理者はデータベースを作成できます。",
  ],
  "grant.adminRegisteredLocations": [
    "数据湖管理员可以访问数据湖中的注册位置。",
    "The data lake administrator can access registered data lake locations.",
    "データレイク管理者は、データレイク内の登録済みロケーションにアクセスできます。",
  ],
  "grant.adminManagedGrant": [
    "数据湖管理员可授予本账号对象的此项权限。实际请求仍需通过 IAM 检查。",
    "The data lake administrator can grant this permission on the account’s object. The actual request still needs IAM authorization.",
    "データレイク管理者は、このアカウントのオブジェクトに対する許可を付与できます。実際のリクエストには IAM の認可も必要です。",
  ],
  "grant.recipientAdminRegrantUnverified": [
    "缺少账号级建表授权的来源，无法确认接收账号管理员可以转授新表权限。",
    "Account-level table creation evidence is missing, so the recipient administrators’ ability to regrant access cannot be verified.",
    "アカウントレベルのテーブル作成の証拠がないため、受信側の管理者がアクセスを再付与できるか確認できません。",
  ],
  "grant.objectDescribeFromPermission": [
    "本账号 IAM 身份的适用对象权限派生 DESCRIBE。",
    "An applicable object permission for a same-account IAM identity implies DESCRIBE.",
    "同一アカウント内の IAM アイデンティティが対象オブジェクトへの許可を持つ場合、DESCRIBE が暗黙的に許可されます。",
  ],
  "grant.databaseVisibilityFromTablePermission": [
    "本账号的表授权使其数据库可见。",
    "A same-account table grant makes its database visible.",
    "同一アカウント内でテーブルへの許可が付与されると、そのデータベースが表示されます。",
  ],
  "grant.catalogDescribeFromDatabasePermission": [
    "本账号的数据库授权为所属 Catalog 派生 DESCRIBE。",
    "A same-account database permission implies DESCRIBE on its Catalog.",
    "同一アカウント内のデータベースへの許可により、所属する Catalog への DESCRIBE が暗黙的に許可されます。",
  ],
  "grant.tagManagementImpliesDescribe": [
    "标签或表达式的管理权限包含 DESCRIBE。",
    "Tag or expression management permission includes DESCRIBE.",
    "タグまたは式の管理許可には DESCRIBE が含まれます。",
  ],
  "grant.catalogDescribeFromDatabaseDescribe": [
    "本账号数据库的 DESCRIBE 为所属 Catalog 派生 DESCRIBE。",
    "DESCRIBE on a same-account database implies DESCRIBE on its Catalog.",
    "同一アカウント内のデータベースに対する DESCRIBE により、所属する Catalog への DESCRIBE が暗黙的に許可されます。",
  ],
  "grant.databaseVisibilityFromTableDescribe": [
    "本账号命名表的 DESCRIBE 使其数据库可见。",
    "DESCRIBE on a named same-account table makes its database visible.",
    "同一アカウント内の名前付きテーブルへの DESCRIBE により、そのデータベースが表示されます。",
  ],
  "grant.noResourceShare": [
    "未找到适用于当前资源和接收账号的可用共享记录。",
    "No usable share record was found for the resource and recipient account.",
    "対象リソースと受信側アカウントに適用できる共有レコードは見つかりませんでした。",
  ],
  "grant.partialSelectMetadata": [
    "仅有部分列或没有列 SELECT 权限时，移除 Spark schema 属性，保留 Avro schema 参数。",
    "With partial or no column SELECT, Spark schema properties are omitted and Avro schema parameters are retained.",
    "一部の列にしか SELECT がない場合や、どの列にも SELECT がない場合、Spark スキーマのプロパティを省き、Avro スキーマのパラメータは保持します。",
  ],
  "grant.deletedGlueObject": [
    "对象或 Glue 映射已删除。",
    "The object or Glue mapping was deleted.",
    "オブジェクトまたは Glue のマッピングが削除されています。",
  ],
  "grant.noPermissionInCompleteSnapshot": [
    "相关授权已完整采集，未找到其它适用权限。",
    "The relevant grants were captured in full. No other applicable permission was found.",
    "関連する付与はすべて記録されています。他に適用可能な許可はありませんでした。",
  ],
  "grant.incompleteGrantCollection": [
    "相关授权未标明完整，可能缺少生产方授权或其它记录。",
    "The relevant grants are not marked complete. Producer grants or other records may be missing.",
    "関連する付与が完全に記録されているか不明です。提供側の付与やその他のレコードが不足している可能性があります。",
  ],
  "grant.wildcardShareScopeUnverified": [
    "未采集能证明通配授权共享范围的对象。",
    "No objects were captured that establish the shared scope of the wildcard grant.",
    "ワイルドカード付与の共有範囲を確認できる対象オブジェクトが記録されていません。",
  ],
  "grant.regrantScopeNotCovered": [
    "没有已知的可转授权限涵盖请求范围。",
    "No known regrantable permission covers the requested scope.",
    "リクエストの範囲を対象とする、再付与可能な既知の許可がありません。",
  ],
  "grant.regrantWithinRecipientAccount": [
    "接收方仅可向其账号内的具体身份转授。",
    "The share recipient can regrant only to individual identities in its own account.",
    "共有の受信側は、自分のアカウント内の個別アイデンティティにのみ再付与できます。",
  ],
  "grant.sharedDbCreatedTableSameAccountRegrant": [
    "在共享数据库中创建的表只可向己方账号内身份转授权限。",
    "Permissions on a table created in a shared database can only be regranted to identities in the grantor’s own account.",
    "共有データベース内で作成したテーブルへの許可は、付与者と同じアカウントのアイデンティティにのみ再付与できます。",
  ],
  "grant.adminMayProposeGrant": [
    "本账号数据湖管理员可以授予此对象的权限，实际请求仍需通过 IAM 检查。",
    "This account’s data lake administrator can grant permission on the object. The actual request still needs a separate IAM check.",
    "このアカウントのデータレイク管理者は、対象オブジェクトへの許可を付与できます。実際のリクエストには別途 IAM の確認が必要です。",
  ],
  "grant.missingProposedTagExpression": [
    "未采集拟议 LF-Tag 表达式的正文。",
    "The proposed LF-Tag expression body was not captured.",
    "提案された LF-Tag 式の内容が記録されていません。",
  ],
  "grant.missingUpstreamTagExpression": [
    "未采集上游 LF-Tag 表达式。",
    "The upstream LF-Tag expression was not captured.",
    "上流の LF-Tag 式が記録されていません。",
  ],
  "grant.tagExpressionOptionUnverified": [
    "缺少 GrantWithLFTagExpression 的独立证据。",
    "Independent evidence for GrantWithLFTagExpression is missing.",
    "GrantWithLFTagExpression を確認できる独立した証拠がありません。",
  ],
  "grant.consumerTagExpressionSubset": [
    "接收账号管理员可转授原表达式或其子集，资源范围仍受上游表达式限制。",
    "The recipient administrator can regrant the original expression or a subset. The upstream expression still limits the resources.",
    "受信側の管理者は元の式またはその部分集合を再付与できます。対象リソースは引き続き上流の式の範囲に制限されます。",
  ],
  "grant.wildcardRegrantCoversProposal": [
    "可转授的通配范围涵盖拟议的通配范围。",
    "The regrantable wildcard scope covers the proposed wildcard scope.",
    "再付与可能なワイルドカードの範囲に、提案されたワイルドカードの範囲が含まれています。",
  ],
  "grant.proposedGrantTargetDeleted": [
    "拟议授权对应的 Glue 对象已删除。",
    "The target Glue object for the proposed grant was deleted.",
    "提案された付与の対象 Glue オブジェクトが削除されています。",
  ],
  "grant.checkShareVersions": [
    "根据共享双方的当前版本检查授权机制和资源类型。",
    "Check the grant mechanism and resource type against both accounts’ current sharing versions.",
    "共有元と共有先の現在の共有バージョンに照らして、付与の仕組みとリソースタイプを確認します。",
  ],
  "grant.proposedDatashareIamAllowedPrincipals": [
    "Redshift datashare 联邦表禁止授予 IAMAllowedPrincipals。",
    "Redshift datashare federated tables cannot be granted to IAMAllowedPrincipals.",
    "Redshift datashare のフェデレーションテーブルに対する許可を IAMAllowedPrincipals に付与することはできません。",
  ],
  "grant.invalidProposedPermission": [
    "拟议权限或 grant option 不适用于此资源类型。",
    "The proposed permission or grant option is invalid for this resource type.",
    "提案された許可または付与オプションは、このリソースタイプには無効です。",
  ],
  "grant.superUserCatalogOnly": [
    "SUPER_USER 仅可授予本账号指定身份，且仅适用于非默认 Catalog。",
    "SUPER_USER can only be granted to a specific identity in the same account for a non-default Catalog.",
    "SUPER_USER は、既定以外の Catalog に対して、同一アカウント内の特定のアイデンティティにのみ付与できます。",
  ],
  "grant.proposedAbacUnsupported": [
    "ABAC 不支持 LF-Tag 策略授权、Identity Center 授权或 grant option。",
    "ABAC does not support LF-Tag policy grants, Identity Center grants, or grant options.",
    "ABAC は LF-Tag ポリシーの付与、Identity Center への付与、付与オプションに対応していません。",
  ],
  "grant.invalidProposedTagExpression": [
    "未采集有效的 LF-Tag 表达式正文。",
    "A valid LF-Tag expression body was not captured.",
    "有効な LF-Tag 式の内容が記録されていません。",
  ],
  "grant.udfPrincipalFullSelectOnly": [
    "UDF 身份的自定义表授权仅支持整表 SELECT。",
    "Custom table grants to UDF identities support only full-table SELECT.",
    "UDF アイデンティティに対するカスタムのテーブル付与では、テーブル全体への SELECT のみがサポートされます。",
  ],
  "grant.missingProposedGrantFilter": [
    "未采集拟议授权引用的过滤器。",
    "The filter referenced by the proposed grant was not captured.",
    "提案された付与が参照するフィルターが記録されていません。",
  ],
  "grant.proposedTableColumnConflict": [
    "受让人的现有授权与拟议部分列权限或表管理权限冲突。",
    "The recipient’s current grants conflict with the proposed partial-column or table management permission.",
    "受け手の現在の付与が、提案された一部の列への許可またはテーブル管理許可と競合します。",
  ],
  "grant.dataFilterLimit": [
    "每张表对同一身份最多可授予 100 个数据过滤器。",
    "Each identity can be granted up to 100 data filters per table.",
    "1 人のアイデンティティに付与できるデータフィルターは、テーブルごとに最大 100 個です。",
  ],
  "grant.dataFilterRequiresTable": [
    "视图、资源链接及其它非表资源不能作为数据过滤器目标。",
    "Views, resource links, and other resources that are not tables cannot be data filter targets.",
    "ビュー、リソースリンクなど、テーブル以外のリソースはデータフィルターの対象にできません。",
  ],
  "grant.proposalMissingInputs": [
    "未提供拟议授权的受让身份、选择器或权限。",
    "The proposed grant is missing a recipient identity, selector, or permission.",
    "提案された付与に受け手のアイデンティティ、セレクター、または許可が指定されていません。",
  ],
  "grant.recipientIdentityUnverified": [
    "未采集受让身份的账号或类型。",
    "The recipient identity’s account or type was not captured.",
    "受け手のアイデンティティのアカウントまたは種類が記録されていません。",
  ],
  "grant.proposalScopeUnresolved": [
    "无法确定拟议授权所针对的组织、区域或资源范围。",
    "The organization, Region, or resource scope of the proposed grant could not be resolved.",
    "提案された付与の組織、リージョン、またはリソース範囲を特定できません。",
  ],
  "grant.proposalEligibilityEvaluated": [
    "已按拟议范围判断 LF 转授资格。IAM 另按具体请求检查。",
    "Lake Formation regrant eligibility was evaluated for the proposed scope. IAM is checked separately for the actual request.",
    "提案された範囲について Lake Formation の再付与資格を評価しました。実際のリクエストの IAM は別途確認します。",
  ],
  "fact.registrationConflict": [
    "表的主位置与注册记录的范围或模式冲突。",
    "The table’s primary location conflicts with the registration record’s scope or mode.",
    "テーブルのプライマリロケーションが登録レコードの範囲またはモードと矛盾しています。",
  ],
  "fact.registrationLf": [
    "对象存储位置已使用 Lake Formation 模式注册。",
    "The object’s storage location is registered in Lake Formation mode.",
    "オブジェクトのストレージロケーションは Lake Formation モードで登録されています。",
  ],
  "fact.registrationHybrid": [
    "对象存储位置已使用混合访问模式注册。",
    "The object’s storage location is registered in hybrid access mode.",
    "オブジェクトのストレージロケーションはハイブリッドアクセスモードで登録されています。",
  ],
  "fact.registrationUnregistered": [
    "对象存储位置未注册。",
    "The object’s storage location is unregistered.",
    "オブジェクトのストレージロケーションは登録されていません。",
  ],
  "fact.registrationUnknown": [
    "未能确认对象存储位置的注册模式。",
    "The storage registration mode could not be verified.",
    "オブジェクトのストレージロケーションの登録モードを確認できません。",
  ],
  "fact.noShareRecord": [
    "未采集适用的跨账号共享记录。",
    "No applicable cross-account share record was captured.",
    "適用可能なクロスアカウント共有レコードが記録されていません。",
  ],
  "fact.shareScopeMismatch": [
    "共享对象、生产方、接收方或区域与此资源不匹配。",
    "The shared object, producer, recipient, or Region does not match this resource.",
    "共有オブジェクト、提供側、受信側、またはリージョンがこのリソースと一致しません。",
  ],
  "fact.shareUnavailable": [
    "共享未激活、未被接受、已撤销，或缺少必要的 Glue 或 RAM 配置。",
    "The share is inactive, unaccepted, revoked, or missing a required Glue or RAM configuration.",
    "共有が無効、未承認、取り消し済み、または必要な Glue か RAM の設定が不足しています。",
  ],
  "fact.shareScopeUnknown": [
    "未采集共享对象或接收账号的确切范围。",
    "The exact shared objects or recipient account were not captured.",
    "共有対象のオブジェクトまたは受信側アカウントの正確な情報が記録されていません。",
  ],
  "fact.shareConfigurationUnknown": [
    "未采集同时使用 Glue 资源策略与 RAM 所需的配置。",
    "The configuration for using a Glue resource policy with RAM was not captured.",
    "Glue リソースポリシーと RAM を併用するための設定が記録されていません。",
  ],
  "fact.shareAvailable": [
    "此对象的跨账号共享仍可用。",
    "The cross-account share for this object is available.",
    "このオブジェクトのクロスアカウント共有を利用できます。",
  ],
}
