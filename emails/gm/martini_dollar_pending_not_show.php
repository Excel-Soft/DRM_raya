<?php
include(__DIR__ ."/../../func.php");
use PHPMailer\PHPMailer\PHPMailer;
use PHPMailer\PHPMailer\Exception;

require __DIR__ .'/../../../assets/PHPMailer/PHPMailer/src/Exception.php';
require __DIR__ .'/../../../assets/PHPMailer/PHPMailer/src/PHPMailer.php';
require __DIR__ .'/../../../assets/PHPMailer/PHPMailer/src/SMTP.php';

 $quedates = AutoQueSystemDate(); 
$dates = explode("/",$quedates);
$start = $dates[0];
$end = $dates[1];  
$datetime = date('Y-m-d h:i:s');
$query="SELECT * FROM webxl_dollars_received_history WHERE show_ab = 'Not Show' AND buy_date < DATE_SUB(NOW(), INTERVAL 48 HOUR)";
$runu = mysqli_query($con ,$query);
$cot = mysqli_num_rows($runu);

	if($cot > 0 ){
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
                    $mail->setFrom('support@webexcels.pk', 'Martini Pending');
                    // $mail->addAddress('afaq@webexcels.com');
                   
                    $mail->addAddress('info@webexcels.com');
                    $mail->addAddress('hurrabbas@webexcels.com');
                    $mail->addAddress('mubashir@webexcels.com');
                    $mail->addAddress('arslanlhr@webexcels.com');
                     $mail->addAddress('kashif@webexcels.com');
                    $mail->addReplyTo('support@webexcels.pk' , 'Replay');
                     $mail->CharSet = 'UTF-8';
                    $mail->isHTML(true);                                  //Set email format to HTML
                    $mail->Subject = 'Martini Pending';
					
					  // $qury1 = "INSERT INTO `webxl_penalty` (`user_id`, `head`, `amount`, `confirm`, `date`) VALUES ('54340','Martini Pending','200','Pending','$datetime')";
					  // $run1 = mysqli_query($con,$qury1); 
					
                    $mail->Body= 'Attention To All Team Members, <br>
                    
                    Hi there! We are sorry to inform you that our response time has been delayed by more than 48 hours. <br>
					<br>';
                    $mail->Body.='
                     <table class="table align-middle table-nowrap" border="1">
                     						<thead>
                                                <tr class="bg-info">
                                                    <th>#</th>
                                                    <th>Date</th>
                                                    <th>Buyer</th>
                                                    <th>Email</th>
                                                    <th>Dollar Rate</th>
                                                    <th>Dollar</th>
                                                    
                                               
                                                </tr>
                                            </thead>
                                                        <tbody>';
                                                           $n=0;
                                                           $Total=0;
                                                              $companies = json_decode(buyer_dollar_ab_not_show());
                                                              foreach($companies as $list){
																	 $n++;
                                                              $Total = $Total + $list->dollars;
                                                            $mail->Body.='<tr>
                                                                <td>
                                                                   '.$n.'
                                                                </td>

                                                                <td>
                                                                  '.date('d M Y',strtotime($list->buy_date)).'
                                                                      
                                                                   
                                                                </td>

                                                                <td>
                                                                     '.username($list->buyer_main).'
                                                                </td>
 																<td>
                                                                    '.$list->buyer_reference_paypal_email.'
                                                                </td>
                                                                <td>
                                                                    '.$list->dollar_rate.'
                                                                </td>
                                                                <td> $ '.$list->dollars.'</td>
                                                           </tr>';
                                                             }
                                                     
                  
                    
    $mail->Body.='</tbody>
    <tr>
       <td><b>Total</b> </td><td></td><td></td><td></td><td></td><td> <b>$ '.$Total.'</b></td>
     </tr>
    </table>';
                   
                    $mail->Body.='<br>
					Thank you for your prompt attention to this matter.
					 <br>';
					$temp = $mail->Body;
  
 if(!$mail->Send()){
      echo "Mailer Error: " . $mail->ErrorInfo;
   }else{
 
       // return 'send';
 echo "Send Email";
   } 
   
    
    }  
        
?>