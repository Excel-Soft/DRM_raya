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
                    $mail->setFrom('support@webexcels.pk', 'Payments Recovery');
                    // $mail->addAddress('waqas@webexcels.com');
      				$mail->addAddress('qamar@webexcels.com');
                    $mail->addAddress('info@webexcels.com');
                    $mail->addAddress('hurrabbas@webexcels.com');
                    // $mail->addAddress('arslan@webexcels.com');
                    $mail->addReplyTo('support@webexcels.pk' , 'Replay');
                    
                    $mail->isHTML(true);                                  //Set email format to HTML
                    $mail->Subject = 'Payments Recovery';
                    $mail->Body= 'Attention To All Team Members, <br>

					Please be advised that payments for company accounts are expected to be settled by the due date. We have noticed some delays in payments recently.<br>

					To avoid any interruptions to your services, kindly ensure that your payments are made promptly.<br>
					<br>';
                    $mail->Body.='<table id="daily" border="1" style="border-collapse: collapse;" class="table table-sm table-striped border table-bordered dt-responsive  nowrap w-100">
                    <thead>
 					<tr class="table-success">

                       <th>No</th>
    					<th>Installment Date</th>
    					<th>Company</th>
    					<th>Person</th>
    					<th>Grand Total Dollar</th>
    					<th>Grand Total Pkr</th>
    					<th>Cheque No</th>
    					<th>Pay</th>
   	 					<th>Due</th>
    					<th>Create Date</th>
                     </tr>
                    </thead>
                    <tbody>';
					$n=0;
      $total =0;                     
      $total1 =0;                     
       $pay =0;  
 		$today = date('Y-m-d');
	 $query = "select * from `webxl_verify_gm_delay_amount` where delay_dollar_status = 'Delay' AND acc_status = 'Pending' Order by id asc";
                   
                                                           $retval = mysqli_query($con , $query);
                                                           $cot = mysqli_num_rows($retval); 
                                                         if($cot > 0){
                                                           $row= mysqli_fetch_assoc($retval);
                                                 
                                              
                                                     do{
                                                         $id = $row['id'];
                                                           $query1 = "select * from `webxl_verify_gm_delay_amount` Where id = '$id'";
                                                           $retval1 = mysqli_query($con , $query1);
                                                           $row1= mysqli_fetch_assoc($retval1);   

                                                             $name = username($row['user_id']);
                                                             $pay1 =$row['current_dollar_pay'];
                                                         	$total = $total + $row['delay_dollars'];
                                                         	$total1 = $total1 + $row['delay_pkr'];
                                                         $pay = $pay + $pay1;
                                                     	$comname = comname($row['com_id']);
                                                     	 $n++;
                                                     $before_balnce = $row['delay_dollars'] - $row['current_dollar_pay'];
                                                    
                                                     if($today >= $row1['pay_date']){
                                                     	$color = 'text-danger';
                                                     }else{
                                                     	$color = '';
                                                     }
					  $mail->Body.='<tr>
          <th>'.$n.'</th>
          <th scope="row">'.$row1['pay_date'].'</th>
          <td class="'.$color.'">'.comname($row['com_id']).'</td>
          <td>'.username($row['user_id']).'</td>
          <td>$ '.$row['delay_dollars'].'</td>
          <td>'.$row['delay_pkr'].'</td>
          <td>'.$row['cheque_no'].'</td>
          <td>$ '.$row['current_dollar_pay'].'</td>
          <td>$ '.($row['delay_dollars'] - $row['current_dollar_pay']).'</td>
          <td>'.date('d-m-Y',strtotime($row['create_at'])).'</td>
      </tr>';
       } while($row= mysqli_fetch_assoc($retval));}
     
      $mail->Body.='<tr>
          <th><b>Total</b></th>
          <th scope="row"></th>
          <th></th>
          <th></th>
          <th>$ '.$total.'</th>
          <th>'.$total1.'</th>
          <th></th>
          <th>$'.$pay.'</th>
          <th>$'.($total - $pay).'</th>
           <th></th>
      </tr>';
					  
				$mail->Body.='</tbody>
                	</table>';
                    $mail->Body.='<br>
					Thank you for your understanding.
					 <br>';
					$temp = $mail->Body;
  
 if(!$mail->Send()){
      echo "Mailer Error: " . $mail->ErrorInfo;
   }else{
 
       return 'send';
   } 
   
    
   
        
?>