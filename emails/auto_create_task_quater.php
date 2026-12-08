<?php
include(__DIR__ ."/../func.php");
	$quedates = AutoQueSystemDate(); 
	$dates = explode("/",$quedates);

    $start_date_same_target = $dates[0];;
    $end_date_same_target = $dates[1];

	$current_year = date('Y');
	$current_date = date('Y-m-d');
	$last_quarter = getLastQuarterDates($current_date);
	$last_start = $last_quarter['start'];
	$last_end = $last_quarter['end'];
	$query="SELECT * FROM webxl_setterget WHERE `start_date`>='$last_start' AND `end_date`<='$last_end'  ORDER BY id DESC";
 	$runu = mysqli_query($con ,$query);
 	$cot= mysqli_num_rows($runu);

if ($cot > 0) {
    while ($rowu= mysqli_fetch_assoc($runu)) {
    $terget_id = $rowu['terget_id'];
    $terget_id_user_id = $rowu['user_id'];
    $query0="SELECT * FROM webxl_setterget WHERE `start_date`>='$start_date_same_target' AND `end_date`<='$end_date_same_target' AND terget_id = '$terget_id' AND user_id = '$terget_id_user_id' ORDER BY id DESC";
 	$runu0 = mysqli_query($con ,$query0);
 	$cot0= mysqli_num_rows($runu0);
    if($cot0 == 0){
     $qury = "INSERT INTO `webxl_setterget`(`user_id`, `terget_id`, `terget_cat`, `target_num`, `start_date`, `end_date`, `singDate`) 
     VALUES ('".$rowu['user_id']."','".$rowu['terget_id']."','".$rowu['terget_cat']."','".$rowu['target_num']."',
     '$start_date_same_target','$end_date_same_target','$datetime')";
    $run = mysqli_query($con,$qury);  
    }  
	}
   
 }

?>