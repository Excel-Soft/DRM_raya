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
                    $mail->setFrom('support@webexcels.pk', 'Posting Daily Task');
 					$mail->addReplyTo('support@webexcels.pk' , 'Replay');

					$recipients = array(
   					'farhat@webexcels.com' => 'farhat',
   					'rizwan@webexcels.com' => 'rizwan',
   					'info@webexcels.com' => 'Webexcels official mail',
   						// ..
						);
					foreach($recipients as $email => $name)
					{
   					$mail->addAddress($email);
					}
                    // $mail->addEmbeddedImage('img/webxl-logo.png', 'webxl_logo');



                    //Content
                    $mail->isHTML(true);                                  //Set email format to HTML
                    $mail->Subject = 'Daily Task Report PP';
                    $mail->Body    = '<table id="datatable" border="1" style="border-collapse: collapse;" class="table table-sm table-bordered dt-responsive  nowrap w-100">
                                                    <thead>
                                                    <tr>
                                                        <th>Name</th>
                                                        <th>Company</th>
                                                        <th>Project</th>
                                                        <th>Free</th>
                                                        <th>Task</th>
                                                        <th>Status</th>
                                                        <th>Run</th>
                                                        <th>Spent</th>
                                                    </tr>
                                                    </thead>
                                                    <tbody>';

                     $compines = json_decode(AllDandDandPandPTaskBusyTeamPosting(9));
                    foreach($compines as $copmany){
                      $getUserData = getUserData($copmany->user_id);
                     
                        $mail->Body.=' <tr class="align-middle">
                                                     <td class="d-flex p-2 border-0">
                                                            <div class="p-1 mt-2">
                                                            <h5 class="font-size-12 mt-0 mb-0 p-0">'.username($copmany->user_id).'</h5>
                                                     		<p>'.loginTime($copmany->user_id).'</p>
                                                        </div>
                                                    </td>
                                                        <td>'.comname($copmany->com_id).'</td>
                                                        <td>'.$copmany->project.'<p class="text-muted pb-0 mb-0"><b>Task:</b> '.$copmany->task_name.'</p><p class="text-muted"><b>Detail:</b> '.$copmany->detail.'</p></td>
                                                        <td>'.TodaytaskAssign($copmany->user_id).'</td>
                                                        <td>'.$copmany->hours.':'.$copmany->min.'</td>
                                                        <td>'.$copmany->stauts.'</td>
                                                        <td><span class="badge rounded-pill badge-soft-secondary font-size-11">'.$copmany->timespent.'</span></td>
                                                        <td>'.$copmany->totalTimespent.'</td>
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