<?php
include(__DIR__ ."/../func.php");
$datetime = date('Y-m-d H:i:s');
$quryu = "SELECT * FROM webxl_task_assign WHERE stauts = 'Working' AND soft_task_cname = '' ORDER BY id DESC";
$runu = mysqli_query($con,$quryu );
 while($rowu= mysqli_fetch_assoc($runu)){
$last = $rowu['last_update'];
$taskId = $rowu['id'];
$hoursLimit = $rowu['hours'];
$minLimit = $rowu['min'];

$start = new DateTime($last);
$live = new DateTime(date('Y-m-d H:i:s', time()));
$since_start = $start->diff($live);
$since_startH  = (int)$since_start->h;
$since_startM  = (int)$since_start->i;
$since_startS  = (int)$since_start->s;
$workings = $since_startH.":".$since_startM.":".$since_start->s;

$totaltime = $rowu['totalTimespent'];
$ttimeSp = explode(":",$totaltime);
if ( ! isset($ttimeSp[1])) {
    $ttimeSp[1] = null;
 }
$newHour =  $since_startH + (int)$ttimeSp[0];
$newMin = $since_startM  + (int)$ttimeSp[1];
$newtime = $newHour.":".$newMin.":".$since_startS;
if($newMin > 60)
{
    $hours = floor($newMin / 60);
    $min = $newMin - ($hours * 60);
    $newHour = $newHour + $hours;
    $working = $newHour . ":" .$min;
}
else
    {
        $working = $newHour.":".$newMin.":".$since_start->s;
}
if($newHour >= $hoursLimit)
{
 if ($newMin >= $minLimit)
 {

     $query = "UPDATE `webxl_task_assign` SET `stauts` = 'End', `totalTimespent`='$working', `last_update`='$datetime'  WHERE  `stauts` = 'Working' AND `id` = '$taskId'";
     $retval = mysqli_query($con, $query);
 
 }
}

$query = "UPDATE `webxl_task_assign` SET `timespent` = '$workings', `stauts` = 'Stop', `totalTimespent`='$working', `last_update`='$datetime'  WHERE  `stauts` = 'Working' AND `id` = '$taskId'";
$retval = mysqli_query($con, $query);
if ($retval) {
    echo '<script>window.location.href = "https://webexcels.pk/drm/pms-start-task='.$rowu['pro_id'].'";</script>';
}
}
?>