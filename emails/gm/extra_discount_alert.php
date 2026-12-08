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
$current_date = date('Y-m-d');
$getLastQuarterDates = getLastQuarterDates($current_date);
$LastQueStart = $getLastQuarterDates['start'];
$LastQueEnd = $getLastQuarterDates['end'];

	$totalAvailbleBalance = round(buyer_total_dollar($start,$end),2) + round(buyer_total_dollar($LastQueStart,$LastQueEnd),2);
	$totalextraDiscount = round(buyer_dollar_pay_date_extra_disc($start,$end),2);
	$buyer_dollar_pay_date_extra_disc_not_pay = round(buyer_dollar_pay_date_extra_disc_not_pay($start,$end),2);

	if($buyer_dollar_pay_date_extra_disc_not_pay > $totalAvailbleBalance || $buyer_dollar_pay_date_extra_disc_not_pay >= 10000){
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
                    $mail->setFrom('support@webexcels.pk', 'Extra Discount');
                    // $mail->addAddress('afaq@webexcels.com');
                    $mail->addAddress('kashif@webexcels.com');
                    $mail->addAddress('info@webexcels.com');
                    $mail->addAddress('hurrabbas@webexcels.com');
                     $mail->addAddress('arslanlhr@webexcels.com');
                    $mail->addAddress('mubashir@webexcels.com');
                    $mail->addReplyTo('support@webexcels.pk' , 'Replay');
                     $mail->CharSet = 'UTF-8';
                    $mail->isHTML(true);                                  //Set email format to HTML
                    $mail->Subject = '⚠️ Important Notification: Balance and Discount Thresholds';
					
					
					
                    $mail->Body= 'Attention To All Team Members, <br>
                    
                    We would like to inform you that we will send a notification under the following conditions:<br>

					<b>Extra Discount Received</b>: When your balance crosses $'.$totalextraDiscount.' USD.<br>
					<b>Balance Threshold</b>: When your balance crosses $10,000 USD.<br>
					<b>VM Extra Discount</b>: If the available balance <b>$'.$totalAvailbleBalance.' USD</b> is low and any extra discount <b>$'.$buyer_dollar_pay_date_extra_disc_not_pay.' USD</b> is greater.<br>
					Please ensure that you regularly monitor your account to stay updated on your balance and potential discounts.<br>
					<br>';
                    $mail->Body.='
                    <table id="Vasbvexpor" border="1" class="table table-sm table-bordered table-striped table-hover" style="font-size:11px !important; font-family: "Poppins", sans-serif!important;">
                                            <thead>
                                                <tr class="bg-info">
                                                    <th>#</th>
                                                    <th>Company</th>
                                                    <th>Package</th>
                                                    <th>Price</th>
                                                    <th>Extra Discount</th>
                                                    <th>Method</th>
                                                    <th>Person</th>
                                                    <th>Rc/New</th>
                                                    <th>Days</th>
                                                    <th>Date</th>
                                               
                                                </tr>
                                            </thead>
                                            <tbody>';
                                            $n = 0; 
                                           $totalExtra = 0;
                                             $todayDate = date('Y-m-d');
                                            $current_year = date('Y');
                                            $Totalalibaba_conversion = 0;
                                            $Totalalibaba_conversion_per = 0;
                                            $Totaltconversion = 0;
                                            $Totaltreward = 0;
                                            $Totaltkwa = 0;
                                            $Totaltvas = 0;
                                            $TotalRenew = 0;
               
                          

                            // print_r($terget_id);
         				
                                   $query = "SELECT * FROM webxl_verify_gm WHERE create_date >='$start' AND create_date <='$end' AND (package !='Kwa' AND package !='Ai' AND package !='Cat') AND webxl_pay_status='Pending' ORDER BY `id` DESC";
                                  
                            // $query = "SELECT * FROM webxl_verify_gm Where `user_id`= '$user_gm'  ORDER BY `id` DESC";  
                            $retval = mysqli_query($con , $query);
                            while($row= mysqli_fetch_assoc($retval)){
                                $year_day = $row['create_date'];
                                $t_c_d = date('Y-m-d',strtotime($year_day));
                                $verfy_gm_user = $row['user_id'];
                                $pay_date = $row['pay_date'];
                       			
                      
                            $comData = comData($row['com_id']);
                            $comDataAssign = $comData['assignId'];
                            $comDatacname = $comData['cname'];
		
                            
                     
                                $n++;
                                
                                if($row['renwal']==1){
                                    $renwal = 'New';
                                }
                                if($row['renwal']==0){
                                    $renwal = 'Rc';
                                    $TotalRenew++;
                                }
                                $payDateTime = new DateTime($year_day);
								$currentDateTime = new DateTime('now');
								$interval = $payDateTime->diff($currentDateTime);
								$daysDifference = $interval->days;
								$totalExtra = $totalExtra + $row['extra_discount'];
            $mail->Body.='<tr>
                 <td>'.$n.'</td>
                 <td>'.$comDatacname.'</td>
                <td>'.$row['package'].'</td>
                <td>'.$row['price'].'</td>
                <td>'.$row['extra_discount'].'</td>
               <td>'.$row['status'].'</td>
               <td>'.username($comDataAssign).'</td>
               <td>'.$renwal.'</td>
               <td>'.$daysDifference.'</td>
               <td>'.$row['create_date'].'</td>
             </tr>';
          
                   
        
        }           
                  
                    
    $mail->Body.='</tbody>
    <tr>
                 <td></td>
                 <td><b>Total</b></td>
                <td></td>
                <td></td>
                <td>'.$totalExtra.'</td>
               <td></td>
               <td></td>
               <td></td>
               <td></td>
               <td></td>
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