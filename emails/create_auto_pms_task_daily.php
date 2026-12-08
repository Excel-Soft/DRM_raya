<?php
include(__DIR__ ."/../func.php");


	$current_year = date('Y');
	$current_date = date('Y-m-d');
	$current_day_of_week = date('w');
	$current_day_name = date('l');// 0 (for Sunday) through 6 (for Saturday)
if ($current_day_of_week != 0 && $current_day_name != 'Sunday') { // Check if today is not Sunday (0)

	$last_quarter = getLastQuarterDates($current_date);
	$last_start = $last_quarter['start'];
	$last_end = $last_quarter['end'];
	$query="SELECT * FROM webxl_tasks_list WHERE `repeat_task` = 'daily' ORDER BY id DESC";
 	$runu = mysqli_query($con ,$query);
 	$cot= mysqli_num_rows($runu);

if ($cot > 0) {
    while ($rowu= mysqli_fetch_assoc($runu)) {
    $create_task_id = $rowu['id'];
    $query1="SELECT * FROM webxl_task_assign WHERE `task_id` = '$create_task_id' GROUP BY user_id,task_id ORDER BY id DESC";
 	$runu1 = mysqli_query($con ,$query1);
 	$cot1= mysqli_num_rows($runu1);

if ($cot1 > 0) {
    while ($rowu1= mysqli_fetch_assoc($runu1)) {
     $qury = "INSERT INTO `webxl_task_assign`(`user_id`, `task_id`, `pro_id`, `hours`,
     `min`, `links`, `timespent`, `assign_date`, `stauts`) 
     VALUES ('".$rowu1['user_id']."','".$rowu1['task_id']."','".$rowu1['pro_id']."',
     '".$rowu1['hours']."','".$rowu1['min']."','".$rowu1['links']."','".$rowu1['timespent']."',
     '$datetime','Pending')";
    $run = mysqli_query($con,$qury);  
       
       }
       }
       
	}
   
 }

}

?>