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
// $start = date('Y-m-d');
// $end = date('Y-m-d');  
$current_date = date('Y-m-d');
$getLastQuarterDates = getLastQuarterDates($current_date);
$LastQueStart = $getLastQuarterDates['start'];
$LastQueEnd = $getLastQuarterDates['end'];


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
                    $mail->setFrom('support@webexcels.pk', 'Daily Closing');
                    $mail->addAddress('afaq@webexcels.com');
                    // $mail->addAddress('qamar@webexcels.com');
                        $mail->addAddress('info@webexcels.com');
                    $mail->addAddress('hurrabbas@webexcels.com');
                    // $mail->addAddress('arslan@webexcels.com');
                    $mail->addAddress('arslanlhr@webexcels.com');
                    $mail->addReplyTo('support@webexcels.pk' , 'Replay');
                     $mail->CharSet = 'UTF-8';
                    $mail->isHTML(true);                                  //Set email format to HTML
                    $mail->Subject = 'Daily Closing';
					
					
					
                   $mail->Body= '<table id="datatable0" border="1" class="table table-bordered dt-responsive  nowrap w-100">
                <thead>
                 <tr class="table-warning" style="background-color:#fcf0db;text-align:center;">
					<td colspan="4">Start: '.$start.' End: '.$end.'</td>
				</tr>
                <tr>
                <th scope="col" class="table-success" style="background-color:#d6f3e9;">Dollar</th>
                <th scope="col" class="table-success" style="background-color:#d6f3e9;">Amount</th>
                <th scope="col" class="table-danger" style="background-color:#fde1e1;">Cash</th>
                <th scope="col" class="table-danger" style="background-color:#fde1e1;">Amount</th>
                </tr>
                </thead>
                <tbody><tr>
                <td><h5 class="font-size-12 mb-1">Total Available Balance</h5></td>
                <td>$ '.(round(buyer_total_dollar($start,$end),2) + round(buyer_total_dollar($LastQueStart,$LastQueEnd),2)).'</td>
                <td><h5 class="font-size-12 mb-1">In Hand Cash</h5></td>
                <td>Pkr '.(round((round((cash_in_hand_gm_pkr_all_over_All_cash_in_hand('Cash Received',$start,$end)),2) + round((partial_cash_in_hand_gm_pkr_by_date_cash_in_han('Cash Received',$start,$end)),2) +
							round((partial_cash_in_hand_gm_pkr_by_date('Cash Received',$start,$end)),2) + round((partial_cash_in_hand_gm_pkr_by_date('Online Paid',$start,$end)),2))
							- (buyer_total_pkr_amount_received_history($start,$end) - round(buyer_total_pkr_amount_received_history_dollar_by_user_pkr($start,$end,55),2)),2)).'</td>
                </tr>
                <tr>
             	<td ><h5 class="font-size-12 mb-1"> Current Quarter</h5></td>
                <td>$ '.(round(buyer_total_dollar($start,$end),2)).'</td>
                <td ><h5 class="font-size-12 mb-1">Full Cash</h5></td>
                <td>PKR '.(round((round((cash_in_hand_gm_pkr_all_over_All_cash_in_hand('Cash Received',$start,$end)),2) + round((partial_cash_in_hand_gm_pkr_by_date_cash_in_han('Cash Received',$start,$end)),2) +
						round((partial_cash_in_hand_gm_pkr_by_date('Cash Received',$start,$end)),2) + round((partial_cash_in_hand_gm_pkr_by_date('Online Paid',$start,$end)),2)),2)).'</td>
                </tr>
                 <tr>
                <td ><h5 class="font-size-12 mb-1"> Last Quarter </h5></td>
                <td>$ '.(round(buyer_total_dollar($LastQueStart,$LastQueEnd),2)).'</td>
                <td><h5 class="font-size-12 mb-1">Full Payment</h5></td>
                <td>PKR '.(round((cash_in_hand_gm_pkr_all_over_All_cash_in_hand('Cash Received',$start,$end)),2)).'</td>
                </tr>
                 <tr>
				<td ><h5 class="font-size-12 mb-1"> Required To Pay</h5></td>
                <td>$ '.(round(webxl_required_dollars_to_pay() + webxl_required_dollars_to_pay_full_payment(),2)).'</td>
                <td><h5 class="font-size-12 mb-1">Full Online Paid </h5></td>
                <td>PKR '.(round((cash_in_hand_gm_pkr_all_over_All_cash_in_hand('Online Paid',$start,$end)),2)).'</td>
                </tr>
    			<tr>
				<td ><h5 class="font-size-12 mb-1"> Gap </h5></td>
                <td>$ '.(round(buyer_total_dollar($start,$end) + buyer_total_dollar($LastQueStart,$LastQueEnd),2) - round(webxl_required_dollars_to_pay() + webxl_required_dollars_to_pay_full_payment(),2)).'</td>
                <td><h5 class="font-size-12 mb-1">Advance Loan</h5></td>
                <td>PKR '.(round((partial_cash_in_hand_gm_pkr_by_date_cash_in_han('Cash Received',$start,$end)),2)).'</td>
                </tr>
				<tr>';
				if((round((cash_in_hand_gm_pkr_all_over_All_cash_in_hand('Cash Received',$start,$end) +
                                 partial_cash_in_hand_gm_pkr_by_date_cash_in_han('Cash Received',$start,$end)
                                + partial_cash_in_hand_gm_pkr_by_date('Cash Received',$start,$end)
                                + partial_cash_in_hand_gm_pkr_by_date('Online Paid',$start,$end) ) - buyer_total_pkr_amount_received_history($start,$end),2)) > 0){
                $getFunds = round((round((cash_in_hand_gm_pkr_all_over_All_cash_in_hand('Cash Received',$start,$end))
                                         +  partial_cash_in_hand_gm_pkr_by_date_cash_in_han('Cash Received',$start,$end)
                                + partial_cash_in_hand_gm_pkr_by_date('Cash Received',$start,$end)
                                + partial_cash_in_hand_gm_pkr_by_date('Online Paid',$start,$end)      
                             - buyer_total_pkr_amount_received_history($start,$end),2) ) / doller(),2);
                }else{
                $getFunds = 0;
                } 
				$mail->Body.='<td ><h5 class="font-size-12 mb-1">Get Founds </h5></td>
                <td>$ '.$getFunds.'</td>
                <td><h5 class="font-size-12 mb-1">Partial</h5></td>
                <td>PKR '.(round((partial_cash_in_hand_gm_pkr_by_date('Cash Received',$start,$end)),2)).'</td>
                </tr>
				<tr>';
                $buyerTotal = round(buyer_total_dollar($start,$end), 2);
				$requiredDollars = round(webxl_required_dollars_to_pay() + webxl_required_dollars_to_pay_full_payment(), 2);
				$difference = $buyerTotal - $requiredDollars;
				if ($difference > 0) {
 				   $afterGap = -$getFunds;
				} else {
    				$afterGap = $getFunds;
				} 
				$mail->Body.='<td ><h5 class="font-size-12 mb-1">After Funds Gap </h5></td>
                <td>$ '.$afterGap.'</td>
                <td><h5 class="font-size-12 mb-1">Partial Online Paid</h5></td>
                <td>PKR '.(round((partial_cash_in_hand_gm_pkr_by_date('Online Paid',$start,$end)),2)).'</td>
                </tr>
                 <tr>
                <td><h5 class="font-size-12 mb-1"> Extra Discount Paid </h5></td>
                <td>$ '.(round(buyer_dollar_pay_date_extra_disc_paid($start,$end),2)).'</td>
                <td><h5 class="font-size-12 mb-1">Cheque Amount</h5></td>
                <td>PKR '.(allChequesRemainPkrByTypeDATEWaise('For Dollar','used','no',$start,$end)).'</td>
                </tr>
                 <tr>
                <td><h5 class="font-size-12 mb-1"> Extra Discount Received </h5></td>
                <td>$ '.(round(buyer_dollar_pay_date_extra_disc($start,$end),2)).'</td>
                <td><h5 class="font-size-12 mb-1">Martini Pending</h5></td>
                <td>PKR '.(round(buyer_total_pkr_amount_received_history_martini_pending($start,$end),2)).'</td>
                </tr>
				<tr>
                <td><h5 class="font-size-12 mb-1"> Current Quarter Buy </h5></td>
                <td>$ '.(round(buyer_total_pkr_amount_received_history_dollar($start,$end),2)).'</td>
                <td><h5 class="font-size-12 mb-1">Current Quarter Buy</h5></td>
                <td>PKR '.(round(buyer_total_pkr_amount_received_history($start,$end),2)).'</td>
                </tr>
				<tr>
                <td><h5 class="font-size-12 mb-1">Loan Recovered </h5></td>
                <td>$ '.(round(webxl_recoverd_dollars_date_waise($start,$end),2)).'</td>
                <td><h5 class="font-size-12 mb-1">Loan Recovered</h5></td>
                <td>PKR '.(round(webxl_recoverd_dollars_pkr_date_waise('Cash',$start,$end),2)).'</td>
                </tr>
				<tr>
                <td><h5 class="font-size-12 mb-1">Company Recovery </h5></td>
                <td>$ '.(round(webxl_recover_dollars(),2)).'</td>
                <td><h5 class="font-size-12 mb-1">Company Recovery</h5></td>
                <td>PKR '.(round(webxl_recover_dollars_pkr(),2)).'</td>
                </tr>
				<tr>
                <td><h5 class="font-size-12 mb-1">Webexcels Buy </h5></td>
                <td>$ '.(round(buyer_total_pkr_amount_received_history_dollar_by_user($start,$end,55),2)).'</td>
                <td><h5 class="font-size-12 mb-1">Webexcels Buy</h5></td>
                <td>PKR '.(round(buyer_total_pkr_amount_received_history_dollar_by_user_pkr($start,$end,55),2)).'</td>
                </tr>
                <tr>
                <td><h5 class="font-size-12 mb-1">Pending Gm </h5></td>
                <td>$ '.(round(allTemGmRemainPkrByType('Dollar'),2)).'</td>
                <td><h5 class="font-size-12 mb-1">Pending Gm</h5></td>
                <td>PKR '.(round(allTemGmRemainPkrByType('Pkr'),2)).'</td>
                </tr>
   			 </tbody>
           <tfoot>
               
			</tfoot> 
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
   

        
?>