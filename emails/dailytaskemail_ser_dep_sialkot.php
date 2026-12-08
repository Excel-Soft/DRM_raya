<?php
include(__DIR__ ."/../func.php");
use PHPMailer\PHPMailer\PHPMailer;
use PHPMailer\PHPMailer\Exception;

require __DIR__ .'/../../assets/PHPMailer/PHPMailer/src/Exception.php';
require __DIR__ .'/../../assets/PHPMailer/PHPMailer/src/PHPMailer.php';
require __DIR__ .'/../../assets/PHPMailer/PHPMailer/src/SMTP.php';

            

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
                    $mail->setFrom('support@webexcels.pk', 'Service Daily Task');
 					$mail->addReplyTo('support@webexcels.pk' , 'Replay');


					$recipients = array(
   					'faiza.k@webexcels.com' => 'miss faiza',
   					'info@webexcels.com' => 'Webexcels official mail',
   					'noor@webexcels.com' => 'sir noor',                    
   						// ..
						);
					foreach($recipients as $email => $name)
					{
   					$mail->addAddress($email);
					}
                    // $mail->addEmbeddedImage('img/webxl-logo.png', 'webxl_logo');



                    //Content
                    $mail->isHTML(true);                                  //Set email format to HTML
                    $mail->Subject = 'Daily Report';
                    $mail->Body    = '<table id="daily" border="1" style="border-collapse: collapse;"  class="table table-striped border table-bordered dt-responsive  nowrap w-100">
                    <thead>
                    <tr class="font-size-10" style="border-collapse: collapse;">
                    <th style="border-collapse: collapse;">&nbsp;&nbsp; Name &nbsp;&nbsp;</th>';
                    
                     $role_id = 29;
                    $total_time = 0;
					$user_id = 143;
                    $dailyTargetBook = userDailyTargetBook($role_id);
                    foreach($dailyTargetBook as $dbook){
                        $userDailyTarget =  userDailyTarget($dbook['method'],$user_id);
                        $total_time =  $total_time + ($userDailyTarget * attributeTime($dbook['method']));
                     
                        $mail->Body.='<th>&nbsp;&nbsp;'.str_replace('(','',mb_strimwidth($dbook['method'], 0, 16)).'&nbsp;&nbsp;</th>';
                     }
                     $mail->Body.='<th>&nbsp;&nbsp; Total Time &nbsp;&nbsp;</th>
                    </tr>
                    </thead>
                    <tbody>';

                    $query = "SELECT * FROM `webxl_user` WHERE branch='Sialkot' AND roleId=29 ORDER BY `user_id` DESC";
                    $runu = mysqli_query($con ,$query);
                    while($rowu = mysqli_fetch_assoc($runu)){ 
                    $mail->Body.='<tr class="font-size-10">  
                    <td>&nbsp;&nbsp;<b>'.$rowu['name'].'</b>&nbsp;&nbsp;</td>';
                    $total_time = 0;
                   
                    $dailyTargetBook = userDailyTargetBook($role_id);
                    foreach($dailyTargetBook as $dbook){
                        $userDailyTarget =  userDailyTarget($dbook['method'],$rowu['user_id']);
                        $total_time =  $total_time + ($userDailyTarget * attributeTime($dbook['method']));
                        $mail->Body.='<td>&nbsp;&nbsp;'.$dbook['target'].'('.$userDailyTarget.')' .calculate_percentage_for_display($userDailyTarget,$dbook['target']).'%'.($userDailyTarget * attributeTime($dbook['method'])).'&nbsp;&nbsp;</td>';
                    
                     } 
                     $mail->Body.='<td>&nbsp;&nbsp; W-H 8(480 M)  Spent('.$total_time.' M) &nbsp;&nbsp;</td>
                    </tr>';
                     }
                     $mail->Body.='</tbody>
                </table>';
                   
 if(!$mail->Send()){
      echo "Mailer Error: " . $mail->ErrorInfo;
   }else{
       return 'send';
   }  
        
?>