<?php
declare(strict_types=1);

/** Data-only optimistic writes. Existing routes must keep their current authorization. */
function grade_cells_json(mixed $value): string
{
    $normalize = static function (mixed $item) use (&$normalize): mixed {
        if ($item instanceof stdClass) {
            $properties=get_object_vars($item);ksort($properties,SORT_STRING);$out=new stdClass();
            foreach($properties as $key=>$child)$out->{(string)$key}=$normalize($child);
            return $out;
        }
        if(is_array($item)) {
            if(!array_is_list($item))ksort($item,SORT_STRING);
            foreach($item as &$child)$child=$normalize($child);
        }
        return $item;
    };
    return json_encode($normalize($value),JSON_THROW_ON_ERROR|JSON_UNESCAPED_UNICODE|JSON_UNESCAPED_SLASHES);
}

function grade_cells_path(mixed $path): array
{
    if(!is_array($path)||!array_is_list($path)||!$path)throw new RuntimeException('مسار خلية الدرجة غير صالح');
    foreach($path as $part)if(!is_string($part)||$part==='')throw new RuntimeException('مسار خلية الدرجة غير صالح');
    return $path;
}

function grade_cells_ready(PDO $pdo): void
{
    foreach(['grade_cell_versions','grade_operation_receipts'] as $table) {
        if(!plans_table_exists($pdo,$table))throw new RuntimeException('بروتوكول تأكيد الدرجة غير مهيأ؛ بقيت السجلات دون تغيير');
    }
}

/** Metadata follows the original physical app_state key, including the unscoped legacy schema. */
function grade_cells_context(PDO $pdo,int $cid): int
{
    return app_state_tenant_enabled($pdo)?$cid:0;
}

function grade_cells_calendar(PDO $pdo,int $cid,bool $lock): array
{
    if(!plans_table_exists($pdo,'semesters'))return ['known'=>false,'active_semester_id'=>null];
    $scoped=table_column_exists($pdo,'semesters','complex_id');
    $query=$pdo->prepare('SELECT id FROM semesters WHERE is_active=1'.($scoped?' AND complex_id=?':'').' ORDER BY id'.($lock?' FOR UPDATE':''));
    $query->execute($scoped?[$cid]:[]);$ids=$query->fetchAll(PDO::FETCH_COLUMN);
    return count($ids)>1?['known'=>false,'active_semester_id'=>null]:['known'=>true,'active_semester_id'=>$ids?(string)$ids[0]:null];
}

function grade_cells_store(PDO $pdo,int $cid,string $key,bool $lock): stdClass
{
    if(!in_array($key,['grades','weekly_tests','scientific_grades','halaqa_program_grades'],true))throw new RuntimeException('مخزن الدرجات غير مدعوم');
    $scoped=app_state_tenant_enabled($pdo);
    $query=$pdo->prepare('SELECT value FROM app_state WHERE '.($scoped?'complex_id=? AND ':'').'`key`=?'.($lock?' FOR UPDATE':''));
    $query->execute($scoped?[$cid,$key]:[$key]);$raw=$query->fetchColumn();
    if($lock&&!$pdo->inTransaction())throw new RuntimeException('انتهت معاملة الدرجة؛ لم يُثبّت الطلب',409);
    if($raw===false)return new stdClass();
    $value=json_decode((string)$raw,false,512,JSON_THROW_ON_ERROR);
    if($value===null||$value===[])return new stdClass();
    if(!($value instanceof stdClass))throw new RuntimeException('صيغة مخزن الدرجات تحتاج مراجعة؛ لم تُستبدل أو تُصفّر');
    return $value;
}

function grade_cells_at(stdClass $value,array $path,bool $legacyEmptyArrays=false): array
{
    $current=$value;
    foreach($path as $part) {
        if($legacyEmptyArrays && $current===[])return ['present'=>false];
        if(!($current instanceof stdClass))throw new RuntimeException('بنية خلية الدرجة تغيرت؛ لم تُستبدل بيانات أخرى',409);
        if(!property_exists($current,$part))return ['present'=>false];
        $current=$current->{$part};
    }
    return ['present'=>true,'value'=>$current];
}

function grade_cells_set(stdClass $value,array $path,array $next,bool $legacyEmptyArrays=false): void
{
    $current=$value;$last=array_pop($path);
    foreach($path as $part) {
        if($legacyEmptyArrays && ($current->{$part}??null)===[]) {
            if(!$next['present'])return;
            $current->{$part}=new stdClass();
        }
        if(!property_exists($current,$part)) {
            if(!$next['present'])return;
            $current->{$part}=new stdClass();
        }
        if(!($current->{$part} instanceof stdClass))throw new RuntimeException('بنية خلية الدرجة تغيرت؛ لم يُمس سجل مجاور',409);
        $current=$current->{$part};
    }
    if($next['present'])$current->{$last}=$next['value'];else unset($current->{$last});
}

function grade_cells_version(PDO $pdo,int $context,string $key,array $path,bool $lock): array
{
    $json=grade_cells_json($path);
    $query=$pdo->prepare('SELECT path_json,direct_version,subtree_version FROM grade_cell_versions WHERE context_id=? AND store_key=? AND path_sha256=?'.($lock?' FOR UPDATE':''));
    $query->execute([$context,$key,hash('sha256',$json)]);$row=$query->fetch();
    if(!$row)return ['direct_version'=>null,'subtree_version'=>null];
    if($row['path_json']!==$json)throw new RuntimeException('مرجع نسخة الخلية غير مطابق؛ لم يُصلح أو يُحذف تلقائيًا');
    return $row;
}

function grade_cells_stamp(PDO $pdo,int $context,string $key,array $path,bool $lock): array
{
    $ancestors=[];
    for($i=0;$i<count($path);$i++)$ancestors[]=grade_cells_version($pdo,$context,$key,array_slice($path,0,$i),$lock)['direct_version'];
    return ['ancestors'=>$ancestors,'subtree'=>grade_cells_version($pdo,$context,$key,$path,$lock)['subtree_version']];
}

/** Read metadata only; never initializes a row, attributes a semester, or rewrites stored grades. */
function grade_cells_capture(PDO $pdo,int $cid,string $key,array $paths): array
{
    $owns=!$pdo->inTransaction();
    try {
        if($owns)$pdo->beginTransaction();
        grade_cells_ready($pdo);$context=grade_cells_context($pdo,$cid);$store=grade_cells_store($pdo,$cid,$key,false);$cells=[];
        foreach($paths as $path) {
            $path=grade_cells_path($path);$cells[]=['path'=>$path,'base'=>grade_cells_at($store,$path),'stamp'=>grade_cells_stamp($pdo,$context,$key,$path,false)];
        }
        $result=['calendar_context'=>grade_cells_calendar($pdo,$cid,false),'cells'=>$cells];
        if($owns)$pdo->commit();
        return $result;
    } catch(Throwable $error) {
        if($owns&&$pdo->inTransaction())$pdo->rollBack();
        throw $error;
    }
}

function grade_cells_record_version(PDO $pdo,int $context,string $key,array $path,string $operation): void
{
    for($i=0;$i<=count($path);$i++) {
        $prefix=array_slice($path,0,$i);$row=grade_cells_version($pdo,$context,$key,$prefix,true);
        $direct=$i===count($path)?$operation:$row['direct_version'];$json=grade_cells_json($prefix);
        $query=$pdo->prepare('INSERT INTO grade_cell_versions(context_id,store_key,path_sha256,path_json,direct_version,subtree_version) VALUES(?,?,?,?,?,?) ON DUPLICATE KEY UPDATE direct_version=?,subtree_version=?,updated_at=CURRENT_TIMESTAMP');
        $query->execute([$context,$key,hash('sha256',$json),$json,$direct,$operation,$direct,$operation]);
    }
}

/** A tombstone is the retained version of an explicit removal, even if the value is absent. */
function grade_cells_apply(PDO $pdo,int $cid,string $key,string $operation,array $calendar,array $changes,int $attempt=0,?callable $effect=null,array $effectIdentity=[]): array
{
    $owns=!$pdo->inTransaction();
    try {
        if(!preg_match('/^[A-Za-z0-9_-]{8,128}$/D',$operation)||!$changes)throw new RuntimeException('هوية طلب الدرجة أو خلاياه غير مكتملة');
        if($owns)$pdo->beginTransaction();
        grade_cells_ready($pdo);$context=grade_cells_context($pdo,$cid);
        $store=grade_cells_store($pdo,$cid,$key,true);
        $identity=['protocol'=>1,'key'=>$key,'calendar_context'=>$calendar,'changes'=>$changes];
        if($effectIdentity)$identity['effect']=$effectIdentity;
        $hash=hash('sha256',grade_cells_json($identity));
        $query=$pdo->prepare('SELECT input_sha256 FROM grade_operation_receipts WHERE context_id=? AND store_key=? AND operation_id=? FOR UPDATE');
        $query->execute([$context,$key,$operation]);$known=$query->fetchColumn();
        if($known!==false) {
            if(!hash_equals((string)$known,$hash))throw new RuntimeException('معرّف طلب الدرجة مستخدم لمحتوى مختلف',409);
            if($owns)$pdo->commit();
            return ['operation_id'=>$operation,'input_sha256'=>$hash,'replayed'=>true];
        }
        if(($calendar['known']??null)!==true||grade_cells_json(grade_cells_calendar($pdo,$cid,true))!==grade_cells_json($calendar))throw new RuntimeException('تغيّر سياق الفصل منذ فتح الصفحة؛ بقي الطلب دون كتابة في فصل آخر',409);
        $paths=[];
        foreach($changes as $change) {
            if(!is_array($change))throw new RuntimeException('تعديل الدرجة غير صالح');
            $path=grade_cells_path($change['path']??null);
            foreach(['base','next'] as $field)if(!is_array($change[$field]??null)||!is_bool($change[$field]['present']??null)||($change[$field]['present']&&!array_key_exists('value',$change[$field])))throw new RuntimeException('قيمة الدرجة غير مكتملة');
            foreach($paths as $other)if(array_slice($path,0,min(count($path),count($other)))===array_slice($other,0,min(count($path),count($other))))throw new RuntimeException('طلب الدرجة يحتوي مسارات متداخلة؛ لم يُطبق جزء منه');
            $paths[]=$path;
            if(grade_cells_json(grade_cells_at($store,$path,$key==='halaqa_program_grades'))!==grade_cells_json($change['base'])||grade_cells_json(grade_cells_stamp($pdo,$context,$key,$path,true))!==grade_cells_json($change['stamp']??null))throw new RuntimeException('عدّل مستخدم آخر الخلية أو بنيتها؛ بقيت مسودتك للمقارنة دون استبدال كتابته',409);
        }
        foreach($changes as $i=>$change) {
            grade_cells_set($store,$paths[$i],$change['next'],$key==='halaqa_program_grades');
            grade_cells_record_version($pdo,$context,$key,$paths[$i],$operation);
        }
        if($effect)$effect($store);
        if($key==='grades') grade_cells_project_scientific($pdo,$cid,$store,$changes);
        if(!$pdo->inTransaction())throw new RuntimeException('انتهت معاملة الدرجة قبل تثبيتها؛ لم يكتمل الحفظ',409);
        app_state_upsert($pdo,$key,$store,app_state_tenant_enabled($pdo)?$cid:null);
        $pdo->prepare('INSERT INTO grade_operation_receipts(context_id,store_key,operation_id,input_sha256) VALUES(?,?,?,?)')->execute([$context,$key,$operation,$hash]);
        if($owns)$pdo->commit();
        return ['operation_id'=>$operation,'input_sha256'=>$hash,'replayed'=>false];
    } catch(Throwable $error) {
        if($pdo->inTransaction()) {try {$pdo->rollBack();} catch(Throwable) {}}
        $code=$error instanceof PDOException?(int)($error->errorInfo[1]??0):0;
        if(in_array($code,[1020,1205,1213],true)) {
            if($owns&&!$pdo->inTransaction()&&$attempt<2)return grade_cells_apply($pdo,$cid,$key,$operation,$calendar,$changes,$attempt+1,$effect,$effectIdentity);
            throw new RuntimeException('تعارض حفظ الدرجة؛ أُلغيت المعاملة كاملة. أعد المحاولة بنفس الطلب',409,$error);
        }
        throw $error;
    }
}

function grade_cells_scientific_default(object $config, string $field, mixed $entry): ?string
{
    if (($config->fields->{$field} ?? false) !== true) return null;
    $score = $config->defaultScores->{$field} ?? null;
    if ($field === 'attendance') {
        if (!in_array($entry,['present','late','excused','absent'],true)) return null;
        $score = is_object($score) ? ($score->{$entry} ?? null) : ($entry==='present' ? $score : null);
    } elseif ($field==='hifz' ? !in_array($entry,['half','one','two'],true) : $entry!=='pass') {
        return null;
    }
    return is_numeric($score) ? (string)$score : null;
}

/** Project only the day and fields touched by this confirmed preparation write. */
function grade_cells_project_scientific(PDO $pdo, int $cid, stdClass $grades, array $changes): void
{
    $fields = ['attendance','hifz','rabt','muraja'];
    $dayChanges = array_filter($changes, static fn(array $change): bool =>
        count($change['path'])===5 && $change['path'][2]==='days' && in_array($change['path'][4],$fields,true));
    if (!$dayChanges) return;
    $store = grade_cells_store($pdo,$cid,'scientific_grades',true);
    if (empty((array)($store->configs ?? []))) return;
    $scoped = table_column_exists($pdo,'students','complex_id');
    $query = $pdo->prepare('SELECT halaqa_id FROM students WHERE id=?'.($scoped ? ' AND complex_id=?' : ''));
    $groups = [];
    $changed = false;
    foreach ($dayChanges as $change) {
        [$student,$week,,$day,$field] = $change['path'];
        if (!array_key_exists($student,$groups)) {
            $query->execute($scoped ? [$student,$cid] : [$student]);
            $groups[$student] = (string)$query->fetchColumn();
        }
        $group = $groups[$student];
        $config = $store->configs->{$group} ?? null;
        if (!is_object($config)) continue;
        $entry = $grades->{$student}->{$week}->days->{$day} ?? new stdClass();
        $oldPrep = $change['base']['value'] ?? null;
        $nextPrep = $entry->{$field} ?? null;
        $updates = [$field=>grade_cells_scientific_default($config,$field,$nextPrep)];
        $prior = [$field=>grade_cells_scientific_default($config,$field,$oldPrep)];
        if ($field==='attendance' && in_array($oldPrep,['present','late','excused','absent'],true) &&
            ($nextPrep===null || $nextPrep==='')) {
            foreach (['hifz','rabt','muraja'] as $task) {
                if (property_exists($entry,$task)) continue;
                $updates[$task] = null;
                $prior[$task] = grade_cells_scientific_default($config,$task,$task==='hifz' ? 'one' : 'pass');
            }
        }
        foreach ($updates as $target=>$score) {
            $existing = $store->data->{$group}->{$student}->{$week}->{$day}->{$target} ?? '';
            $override = $store->overrides->{$group}->{$student}->{$week}->{$day} ?? null;
            $explicitCancellation = $target===$field && $score===null && $prior[$target]!==null;
            $clearOverride = false;
            if (($override->{$target} ?? false) === true) {
                // An old edit could set an override before a numeric score was saved.
                // Repair only the explicitly recorded, eligible cell.
                $recoverBlank = $target===$field && $score!==null && is_string($existing) && trim($existing)==='';
                if (!$recoverBlank && !$explicitCancellation) continue;
                $clearOverride = true;
            }
            // An explicit preparation edit uses the teacher's current points.
            // Keep the historical-score guard for indirect attendance cleanup.
            $explicitScore = $target===$field && ($score!==null || $explicitCancellation);
            if (!$explicitScore && $existing!=='' && (!is_numeric($existing) || !is_numeric($prior[$target]) ||
                (float)$existing!==(float)$prior[$target])) continue;
            $next = $score ?? '';
            if ((string)$existing!==$next) {
                $parent = $store;
                foreach (['data',$group,$student,$week,$day] as $key) {
                    if (!isset($parent->{$key}) || $parent->{$key}===[]) $parent->{$key} = new stdClass();
                    if (!is_object($parent->{$key})) continue 2;
                    $parent = $parent->{$key};
                }
                $parent->{$target} = $next;
                $changed = true;
            }
            if ($clearOverride) {
                $override->{$target} = false;
                $changed = true;
            }
        }
    }
    if ($changed) app_state_upsert($pdo,'scientific_grades',$store,app_state_tenant_enabled($pdo)?$cid:null);
}
