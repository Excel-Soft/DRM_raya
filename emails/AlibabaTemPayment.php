<?php
include(__DIR__ ."/../func.php");
use PHPMailer\PHPMailer\PHPMailer;
use PHPMailer\PHPMailer\Exception;

require __DIR__ .'/../../assets/PHPMailer/PHPMailer/src/Exception.php';
require __DIR__ .'/../../assets/PHPMailer/PHPMailer/src/PHPMailer.php';
require __DIR__ .'/../../assets/PHPMailer/PHPMailer/src/SMTP.php';




if(isset($_POST['TodayGenrateEmail'])){          
    $TodayGenrateEmail = $_POST['TodayGenrateEmail'];

			$userData = getUserData($user_id);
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
                    $mail->setFrom('support@webexcels.pk', 'Web Excels');
    				$mail->addAddress($userData['email']);
                    $mail->addReplyTo('support@webexcels.pk' , 'Replay');
                    // $mail->addEmbeddedImage('img/webxl-logo.png', 'webxl_logo');

                    $mail->isHTML(true);    
                    $mail->Subject = 'Alibaba Payment Confirmation';
                    $mail->Body= ' <div  data-simplebar style="max-height: 400px;" >                  
                                          <table id="datatableBothMaleFemale"  border="1"  class="table table-sm align-middle table-nowrap table-check">
                                            <thead>
                                                <tr style="height: 50px; background-color:#f99d39; font-size:16px;">
                                                    <th>No</th>
                                                    <th>Date</th>
                                                    <th>Channel Partner</th>
                                                    <th>Mmem Id</th>
                                                    <th>Company Name</th>
                                                    <th>Product Purchased</th>
                                                    <th>Order Type</th>
                                                    <th>Contract No</th>
                                               		<th>Contact Amount</th>
                                                    <th>PayPal Account</th>
                                                    <th>PayPal Amount</th>
                                                    <th>Attach</th> 
                                                </tr>
                                            </thead>
                                            <tbody>';
                                         
                                                $i=0;
                                                $statusClass='';
                                                $alibabaClass='';

                                                $query = "SELECT * FROM webxl_dollar_pay_temp WHERE pay_status='processing' ORDER BY `id` DESC";
                                                $retval = mysqli_query($con , $query);
                                                $cot = mysqli_num_rows($retval); 
                                                if($cot > 0){
                                                    $row0= mysqli_fetch_assoc($retval);

                                                    do{
                                                        $query0 = "SELECT * FROM webxl_verify_gm WHERE com_id='".$row0['com_id']."' AND id='".$row0['gmid']."'";
                                                		$retval0 = mysqli_query($con , $query0);
                                                		$cot0 = mysqli_num_rows($retval0); 
                                                      	$row= mysqli_fetch_assoc($retval0);
                                                    
                                                        $d = date("Y-d-m", strtotime($row['create_date'])); 
                                                        $to =date('Y-d-m');
                                                        $da = date("d", strtotime($row['create_date'])); 
                                                        $ti = date("h:i", strtotime($row['create_date'])); 

                                                        $m = date("m/y", strtotime($row['create_date']));
                                                        $conam =comname($row['com_id']);
                                                        $usernam =username($row['user_id']);
                                                        // if($d == $to ){
                                                            if($row['status']=='Cash Received'){
                                                                $statusClass='success';
                                                            }elseif($row['status']=='Online Paid'){
                                                                $statusClass='warning';
                                                            }else{
                                                                $statusClass='secondary';
                                                            }
                                                            if($row['alibaba']=='Yes'){
                                                                $alibabaClass='success';
                                                            }elseif($row['alibaba']=='No'){
                                                                $alibabaClass='secondary';
                                                            }else{
                                                                $alibabaClass='warning';
                                                                $alibabaStatus = 'Waiting';
                                                            }
                                                            if($row['renwal']==1){
                                                                $renwal = 'Nc';
                                                            }
                                                            elseif($row['renwal']==0){
                                                                $renwal = 'Rc';
                                                            }
                                                            elseif($row['renwal']==2){
                                                                $renwal = 'Ec';
                                                            }else{
                                                                $renwal = 'None';
                                                            }
                                                            $comData = comData($row['com_id']);
                                                			
                                                    		
                                                   			$comName = comname($row['com_id']);
     														$buyer_detail = $row0['buyer_detail'];
                                                    		$dataArray = json_decode($buyer_detail, true); 
                                                           $i++;
                                               
                                               $mail->Body.=' <tr>
                                                    <td>'.$i.'</td>
                                                    <td>'.date("d-m-Y",strtotime($row0['create_at'])).'</td>
                                                    <td>Web Excels</td> 
                                                    <td>'.$row['member_id'].'</td>
                                                    <td>'.comname($row['com_id']).'</td>
                                                	<td>'.$row['package'].'</td>
                                                    <td>'.$renwal.'</td>
                                                    <td>'.$row['order_id'].'</td>
                                                    <td>'.$row['price'].'</td>
                                                	<td>';
                                     				
                                                	foreach ($dataArray as $item) {
                                                    $mail->Body.='<span>'.$item['buyer_paypal_email'].'<br></span>';
                                                   } 
                                                   $mail->Body.=' </td>
                                                    <td>';
                                     			
                                                	foreach ($dataArray as $item) {
                                                   $mail->Body.='<span>'.$item['dollarUse'].'<br></span>';
                                                    } 
                                                     $mail->Body.='</td>
                                                     <td>';
                                                 		foreach ($dataArray as $item) {
   															 // Fetch image URL from the database
    												$query00 = "SELECT * FROM webxl_dollars_received_history WHERE dollar_slot_id = '".$item['buyer_dollar_short_id']."'";
    												$runu00 = mysqli_query($con, $query00);
    													$row00 = mysqli_fetch_assoc($runu00);

    													if ($row00) {
        												// Download the image temporarily
        												$imageUrl = 'https://webexcels.pk/drm/assets/images/dollar_screenshot/' . $row00['screen_shot'];
        												$localImagePath = '/tmp/' . $row00['screen_shot'];
        												file_put_contents($localImagePath, file_get_contents($imageUrl));
        												// Set a unique CID for each embedded image
        												$cid = 'img' . uniqid();
        												// Embed the image in the email and reference the CID
        												$mail->addEmbeddedImage($localImagePath, $cid);
        												$mail->Body .= '<img src="cid:' . $cid . '" class="rounded-circle avatar-xs" width="50" height="50"><br>';
        												// Optionally add as an attachment with a custom name
        												// $mail->addAttachment($localImagePath, 'short.jpg');
    													}
														}

                                                    $mail->Body.=' </td>
                                                    
                                                </tr>';
                                              
                                                } while($row0= mysqli_fetch_assoc($retval));
                                                }

                                             $mail->Body.='</tbody>
                                        </table>
                                          </div> ';
					$temp = $mail->Body;
                   
 if(!$mail->Send()){
      echo "Mailer Error: " . $mail->ErrorInfo;
   }else{
       echo 'send';
   } 
   
 
}    
        
?>