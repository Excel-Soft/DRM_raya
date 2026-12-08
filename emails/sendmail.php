<?php
include(__DIR__ ."/../func.php");
use PHPMailer\PHPMailer\PHPMailer;
use PHPMailer\PHPMailer\Exception;

require __DIR__ .'/../../assets/PHPMailer/PHPMailer/src/Exception.php';
require __DIR__ .'/../../assets/PHPMailer/PHPMailer/src/PHPMailer.php';
require __DIR__ .'/../../assets/PHPMailer/PHPMailer/src/SMTP.php';




if(isset($_POST['mnge_mail'])){          
    $mnge_mail = $_POST['mnge_mail'];
    $mnge_dep = $_POST['mnge_dep'];
    $com_id = $_POST['com_id'];
    $services = $_POST['services'];
	$items = json_decode($services);
	$lenthItems= count($items);
	$todaySend = TodayEmailHistory($com_id);
	if($todaySend==0){
		$DepNameGetEmails = DepNameGetEmails($mnge_dep);
     	$allEmails = [];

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
                    $mail->addAddress('tempmailfeb14@gmail.com');
                    $mail->addAddress('afaq@webexcels.com');
                    $mail->addAddress('support@webexcels.pk');
           			if($DepNameGetEmails!=Null){
               			$emails =  explode(",",$DepNameGetEmails);
               			foreach($emails as $email){
                    $mail->addAddress($email);
                        $allEmails[] = $email;
               		}}
    				$mail->addAddress($mnge_mail);
                    $mail->addReplyTo('support@webexcels.pk' , 'Replay');
                    // $mail->addEmbeddedImage('img/webxl-logo.png', 'webxl_logo');



                    //Content
                    $mail->isHTML(true);                                  //Set email format to HTML
                    $mail->Subject = 'Project Delay Notice';
                    $mail->Body= ' Dear Team, <br>

					I regret to inform you that our project, <b>'.comname($com_id).'</b>, is facing unexpected delays due to unforeseen challenges. We are actively working to resolve the issues and will provide a detailed update on <b>'.date('d M Y').'</b>.
					<br>
                    <b>Services: </b>';
					for($i=0;$i<=$lenthItems;$i++){ foreach($items[$i] as $key => $item){ if($key=='project'){
					 $mail->Body.= ''.$item.'<br>';
					 }}}
                    $mail->Body.='<br>
					Thank you for your understanding.
					<br>
					Best, <br>
					<b>'.$mnge_dep.'</b>';
					$temp = $mail->Body;
                   
 if(!$mail->Send()){
      echo "Mailer Error: " . $mail->ErrorInfo;
   }else{
 		array_push($allEmails,"$mnge_mail");
 		$totalEmails = json_encode($allEmails);
 		$qury = "INSERT INTO `webxl_email_history` (`com_id`, `user_id`, `temp`, `sender`, `receiver`, `type`) VALUES ('$com_id', '$user_id', '$temp', 'support@webexcels.pk', '$totalEmails', 'Delay Project')";
    	$run = mysqli_query($con,$qury);  
       return 'send';
   } 
   
    }
}    
        
?>