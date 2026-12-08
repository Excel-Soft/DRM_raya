<?php
include(__DIR__ ."/../func.php");
use PHPMailer\PHPMailer\PHPMailer;
use PHPMailer\PHPMailer\Exception;

require __DIR__ .'/../../assets/PHPMailer/PHPMailer/src/Exception.php';
require __DIR__ .'/../../assets/PHPMailer/PHPMailer/src/PHPMailer.php';
require __DIR__ .'/../../assets/PHPMailer/PHPMailer/src/SMTP.php';
       

     	// $allEmails = [];

                $mail = new PHPMailer(true);
                    //Server settings
                    $mail->SMTPDebug = false;                      //Enable verbose debug output
                    $mail->isSMTP();                                            //Send using SMTP
                    $mail->Host       = 'mail.webexcels.pk';                     //Set the SMTP server to send through
                    $mail->SMTPAuth   = false;                                   //Enable SMTP authentication
                    $mail->Username   = 'support@webexcels.pk';                     //SMTP username
                    $mail->Password   = 'SRh9w,=%QNkzyK1F';                               //SMTP password
                    // $mail->SMTPSecure = PHPMailer::ENCRYPTION_SMTPS;            //Enable implicit TLS encryption
                    $mail->SMTPAutoTLS = false;
					$mail->SMTPSecure = false;         //Enable implicit TLS encryption
    				$mail->Port       = 25;                                     //TCP port to connect to; use 587 if you have set `SMTPSecure = PHPMailer::ENCRYPTION_STARTTLS`
                    //Recipients
                    $mail->setFrom('support@webexcels.pk', 'Project Delay');
                    $mail->addAddress('web@webexcels.com');
                    // $mail->addAddress('afaq@webexcels.com');
                    $mail->addAddress('haris@webexcels.com');
                    $mail->addAddress('info@webexcels.com');
                    $mail->addAddress('Kashif@webexcels.com');
                    $mail->addAddress('support@webexcels.com');
    				// if($DepNameGetEmails!=Null){
    				// $emails =  explode(",",$DepNameGetEmails);
    				// foreach($emails as $email){
    				// $mail->addAddress($email);
    				// $allEmails[] = $email;
    				// }}
    				// $mail->addAddress($mnge_mail);
                    $mail->addReplyTo('support@webexcels.pk' , 'Replay');
                    // $mail->addEmbeddedImage('img/webxl-logo.png', 'webxl_logo');



                    //Content
                    $mail->isHTML(true);                                  //Set email format to HTML
                    $mail->Subject = 'Project Delay Notice';
                    $mail->Body= ' Dear Team, <br>

					I regret to inform you that our projects is facing unexpected delays due to unforeseen challenges.<br> We are actively working to resolve the issues and will provide a detailed update on <b>'.date('d M Y').'</b>.
					<br>';
                    $mail->Body.='<table id="daily" border="1" style="border-collapse: collapse;" class="table table-sm table-striped border table-bordered dt-responsive  nowrap w-100">
                    <thead>
                    <tr>
                    <th>Company</th>
                    <th>Project</th>
                    <th>Dead Line</th>
                     </tr>
                    </thead>
                    <tbody>';
					// $todaySend = TodayEmailHistory($com_id);
					// $DepNameGetEmails = DepNameGetEmails($mnge_dep);
					$query="SELECT webxl_dep_project_comm.id,webxl_dep_project_comm.com_id,webxl_dep_project_comm.cname,webxl_dep_project_comm.items,webxl_dep_project_comm.deps,
        			webxl_dep_project_comm.acc_holder,webxl_dep_project_comm.project_total_time,webxl_dep_project_comm.create_at FROM webxl_dep_project_comm ORDER BY webxl_dep_project_comm.id DESC";
    				$runu = mysqli_query($con,$query);
   					while($rowu = mysqli_fetch_assoc($runu)){
                    if($rowu['acc_holder']!='0'){
                   $new_end_date = date('d-m-Y', strtotime($rowu['create_at'].'+'.$rowu['project_total_time'].'days'));
                    $newD = date('d-m-Y');
                     $future = strtotime($new_end_date);
                     $timefromdb = strtotime($newD);//source time
                     $timeleft = $future-$timefromdb;
                     $daysleft = round((($timeleft/24)/60)/60);
                    if($daysleft >= 1 && $daysleft <= 3){
                     $items = json_decode($rowu['items'],true);
                    $lenthItems= count($items);
                    $allPmsDepProjects = json_decode(allPmsDepProjects(10),true);
                    for($i=0;$i<=$lenthItems;$i++){ foreach($items[$i] as $key => $item){ if($key=='pro_id'){
												foreach($allPmsDepProjects as $quot_list){
												$listProject = array($quot_list['name']);
												$VerfyStatusMng = CommisionProjectsMnagerCompleted($rowu['id'],$item);
                                               $comDetailidSpeMng = explode("/",$VerfyStatusMng);
    											$statusMng = $comDetailidSpeMng[0];
												$comPro = comPro($item);
												if (in_array($comPro['project'], $listProject, TRUE)){
                          						 if($statusMng=='Pending'){
					  $mail->Body.='<tr class="font-size-10">  
                    <td>&nbsp;&nbsp;<b>'.$rowu['cname'].'</b>&nbsp;&nbsp;</td>
                    <td>&nbsp;&nbsp;'.$comPro['project'].'&nbsp;&nbsp;</td>
                    <td>&nbsp;&nbsp;'.$new_end_date.'&nbsp;&nbsp;</td>
                    </tr>';
                     }}}
                    }}}}}}
					  $mail->Body.='</tbody>
                	</table>';
                    $mail->Body.='<br>
					Thank you for your understanding.
					 <br>';
					$temp = $mail->Body;
                   
 if(!$mail->Send()){
      echo "Mailer Error: " . $mail->ErrorInfo;
   }else{
 		// array_push($allEmails,"$mnge_mail");
 		// $totalEmails = json_encode($allEmails);
 		// $qury = "INSERT INTO `webxl_email_history` (`com_id`, `user_id`, `temp`, `sender`, `receiver`, `type`) VALUES ('$com_id', '$user_id', '$temp', 'support@webexcels.pk', '$totalEmails', 'Delay Project')";
 		// $run = mysqli_query($con,$qury);  
       return 'send';
   } 
   
    
   
        
?>