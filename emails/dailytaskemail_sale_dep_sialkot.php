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
                    $mail->setFrom('support@webexcels.pk', 'Sale Daily Task');
 					$mail->addReplyTo('support@webexcels.pk' , 'Replay');

					$recipients = array(
   					// 'afaq@webexcels.com' => 'Waqas',
   					'saim@webexcels.com' => 'Saim',
   					'salman@webexcels.com' => 'Salman',
                    // 'khurrammumtaz@webexcels.com' => 'Khurrum',
                    // 'arslan@webexcels.com' => 'Arslan',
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
                    $mail->Subject = 'Daily Report';
                    $mail->Body    = '<table id="addChgFillterSaleService" border="1" class="table table-striped table-bordered dt-responsive table-sm  nowrap w-100">
                                                    <thead style="position: sticky;top: 0;" class="table-success">
                                                    <tr class="font-size-10">
                                                    <th>Name</th>';
                                                    
                                                     $role_id = 25;
                                                    $total_time = 0;
      												$sDay = date('Y-m-d');
      												$eDay = date('Y-m-d');
                                                    $dailyTargetBook = userDailyTargetBook(25,143);
                                                    foreach($dailyTargetBook as $dbook){
                                                        $userDailyTarget =  userDailyTarget($dbook['method'],143);
                                                        $total_time =  $total_time + ($userDailyTarget * attributeTime($dbook['method']));
                                                    
                                                      $mail->Body .= '<th class="text-center">' . str_replace('(', '', mb_strimwidth($dbook['method'], 0, 16)) . '<br>(' . $dbook['target'] . ')</th>';
                                                     } 
                                                     $mail->Body .= '<th class="text-center">Appointment<br>(3)</th>
                                                    <th class="text-center">Meeting<br>(2)</th>
                                                    <th class="text-center">A-<br>(13)</th>
                                                    <th class="text-center">B+<br>(6)</th>
                                                    <th class="text-center">T-Time</th>
                                                    <th class="text-center">Total Time</th>
                                                    </tr>
                                                    </thead>
                                                    <tbody>';
                                                   
                                                    
                                                     $team = 0;
													$teamMobile=0;
													$teamWhatsapp=0;
													$teamOnSiteVisit=0;
													$teamEmail=0;
													$teamSeminar=0;
													$teamWebinar=0;
													$A_minus = 0;
													$B_plus = 0;
                                                    $query = "SELECT * FROM `webxl_user` WHERE branch = 'Sialkot'  AND  roleId=25  ORDER BY `user_id` DESC";
                                                    $runu = mysqli_query($con ,$query);
                                                    while($rowu = mysqli_fetch_assoc($runu)){
                                                    $team++;
                                                   
                                                    $mail->Body .= ' <tr class="font-size-10">  
                                                    <th>'.ucwords($rowu['name']).'</th>';
                                                    
                                                     $role_idu = $rowu['roleId'];
                                                    $total_time = 0;
                                                                                             
                 									$dailyTargetBook = userDailyTargetBook($role_idu,$rowu['user_id']);
  													$teamMobile =  $teamMobile + userDailyTargetTeamCurrentLost('Mobile',$rowu['user_id'],'1 DAY');
  													$teamWhatsapp =  $teamWhatsapp + userDailyTargetTeamCurrentLost('Whatsapp',$rowu['user_id'],'1 DAY');
  													$teamOnSiteVisit =  $teamOnSiteVisit + userDailyTargetTeamCurrentLost('OnSite Visit',$rowu['user_id'],'1 DAY');
  													$teamEmail =  $teamEmail + userDailyTargetTeamCurrentLost('E-mail',$rowu['user_id'],'1 DAY');
  													$teamSeminar =  $teamSeminar + userDailyTargetTeamCurrentLost('Seminar',$rowu['user_id'],'1 DAY');
  													$teamWebinar =  $teamWebinar + userDailyTargetTeamCurrentLost('Webinar',$rowu['user_id'],'1 DAY');
  													$A_minus = $A_minus + COUNT(json_decode(getTeamDataUserByUserGradeDateFillter($rowu['user_id'],'A-',$sDay,$eDay)));
  													$B_plus = $B_plus + COUNT(json_decode(getTeamDataUserByUserGradeDateFillter($rowu['user_id'],'B+',$sDay,$eDay)));
                                                                                             
                                                     $role = $rowu['roleId'];
                                    				$va = explode(",",$role);
                                    				$RoleDD = in_array("25",$va,true);
                                    				if($RoleDD==1){
                                                    $dailyTargetBook = userDailyTargetBook(25,$rowu['user_id']);
                                                    foreach($dailyTargetBook as $dbook){
                                                        $userDailyTarget =  userDailyTarget($dbook['method'],$rowu['user_id']);
                                                        $total_time =  $total_time + ($userDailyTarget * attributeTime($dbook['method']));
                                                    
                                                        
                                                       
                                                         $mail->Body .= '<td style="text-align: center;">('.$userDailyTarget.') '.calculate_percentage_for_display($userDailyTarget,$dbook['target']).'% '.($userDailyTarget * attributeTime($dbook['method'])).'</td>';
                                                    
                                                    } 
                                                     $mail->Body .= '<td style="text-align: center;">('.COUNT(json_decode(getTeamDataUserByUserMeetingDateFillter($rowu['user_id'],$sDay,$eDay))).') '.calculate_percentage_for_display(COUNT(json_decode(getTeamDataUserByUserMeetingDateFillter($rowu['user_id'],$sDay,$eDay))),3).'% </td>
                                                    <td style="text-align: center;">('.COUNT(json_decode(getTeamDataUserByUserMeetingDateFillterManagerApproved($rowu['user_id'],$sDay,$eDay))).') '.calculate_percentage_for_display(COUNT(json_decode(getTeamDataUserByUserMeetingDateFillterManagerApproved($rowu['user_id'],$sDay,$eDay))),2).'%  </td>
                                                    <td style="text-align: center;">'.COUNT(json_decode(getTeamDataUserByUserGradeDateFillter($rowu['user_id'],'A-',$sDay,$eDay))).'</td> 
                                                    <td style="text-align: center;">'.COUNT(json_decode(getTeamDataUserByUserGradeDateFillter($rowu['user_id'],'B+',$sDay,$eDay))).'</td> 
                                                    <td style="text-align: center;">'.DailyTalkTime($rowu['user_id']).'</td> 
                                                    <td style="text-align: center;">'.$total_time.'</td>
                                                    </tr>';
                                                     } } 
                                                     $mail->Body .= '<tr class="font-size-10">
   													<th>Total</th>
   													<th class="text-center">'.$teamMobile.'/'.((userDailyTargetBookBySingleMethod(25,'Mobile') * 1) * $team).'='.calculate_percentage_for_display($teamMobile,((userDailyTargetBookBySingleMethod(25,'Mobile') * 1) * $team)).'%</th>
   													<th class="text-center">'.$teamWhatsapp.'/'.((userDailyTargetBookBySingleMethod(25,'Whatsapp') * 1) * $team).'='.calculate_percentage_for_display($teamWhatsapp,((userDailyTargetBookBySingleMethod(25,'Whatsapp') * 1) * $team)).'%</th>
   													<th class="text-center">'.$teamOnSiteVisit.'/'.((userDailyTargetBookBySingleMethod(25,'OnSite Visit') * 1) * $team).'='.calculate_percentage_for_display($teamOnSiteVisit,((userDailyTargetBookBySingleMethod(25,'OnSite Visit') * 1) * $team)).'%</th>
   													<th class="text-center">'.$teamEmail.'/'.((userDailyTargetBookBySingleMethod(25,'E-mail') * 1) * $team).' = '.calculate_percentage_for_display($teamEmail,((userDailyTargetBookBySingleMethod(25,'E-mail') * 1) * $team)).'%</th>
   													<th class="text-center">'.$teamSeminar.'/'.((userDailyTargetBookBySingleMethod(25,'Seminar') * 1) * $team).' = '.calculate_percentage_for_display($teamSeminar,((userDailyTargetBookBySingleMethod(25,'Seminar') * 1) * $team)).'%</th>
   													<th class="text-center">'.$teamWebinar.'/'.((userDailyTargetBookBySingleMethod(25,'Webinar') * 1) * $team).' = '.calculate_percentage_for_display($teamWebinar,((userDailyTargetBookBySingleMethod(25,'Webinar') * 1) * $team)).'%</th>
   													<th class="text-center">'.COUNT(json_decode(getTeamDataUserByUserMeetingDateFillter($rowu['user_id'],$sDay,$eDay))).' /'.(1 * 3).'='.calculate_percentage_for_display(COUNT(json_decode(getTeamDataUserByUserMeetingDateFillter($rowu['user_id'],$sDay,$eDay))),(1 * 3)).'%</th>
   													<th class="text-center">'.COUNT(json_decode(getTeamDataUserByUserMeetingDateFillterManagerApproved($rowu['user_id'],$sDay,$eDay))).'/'.(1 * 2).'='.calculate_percentage_for_display(COUNT(json_decode(getTeamDataUserByUserMeetingDateFillter($rowu['user_id'],$sDay,$eDay))),(1 * 2)).'%</th>
   													<th class="text-center">'.$A_minus.'/'.(((6 * 1) * $team)).' = '.(calculate_percentage_for_display($A_minus,(6 * 1 * $team))).'%</th>
   													<th class="text-center">'.$B_plus.'/'.(((13 * 1) * $team)).' = '.(calculate_percentage_for_display($B_plus,(13 * 1 * $team))).'%</th>
   													<th class="text-center"></th>
   													<th class="text-center"></th>
  													</tr>
  													<tr>
    												<th>Final</th>
    												<th class="text-center">M + W + E + S + W</th>
    												<th class="text-center">
        											'.round(
            											(
                										calculate_percentage_for_display($teamMobile, (userDailyTargetBookBySingleMethod(25, 'Mobile') * 1 * $team)) +
                										calculate_percentage_for_display($teamWhatsapp, (userDailyTargetBookBySingleMethod(25, 'Whatsapp') * 1 * $team)) +
                										calculate_percentage_for_display($teamEmail, (userDailyTargetBookBySingleMethod(25, 'E-mail') * 1 * $team)) +
                										calculate_percentage_for_display($teamSeminar, (userDailyTargetBookBySingleMethod(25, 'Seminar') * 1 * $team)) +
                										calculate_percentage_for_display($teamWebinar, (userDailyTargetBookBySingleMethod(25, 'Webinar') * 1 * $team))
            											) / 5,
            											0
        												) .'
                                                    	%
    													</th>
    												<th></th>
    												<th class="text-center">Appointment + Meeting</th>
    												<th class="text-center">
        											'.round(
            										calculate_percentage_for_display(
                									COUNT(json_decode(getTeamDataUserByUserMeetingDateFillter($rowu['user_id'], $sDay, $eDay))),
                									(1 * 3)
            										) + 
            										calculate_percentage_for_display(
                									COUNT(json_decode(getTeamDataUserByUserMeetingDateFillter($rowu['user_id'], $sDay, $eDay))),
                									(1 * 2)
            										),
            										0
        											) 
        											.'%
    												</th>
    												<th></th>
    												<th class="text-center">A- (+) B+</th>
    												<th class="text-center">
        											'.round(
            										(
                									calculate_percentage_for_display($A_minus, (6 * 1 * $team)) +
                									calculate_percentage_for_display($B_plus, (13 * 1 * $team))
            										) / 5,
            										0
        											).'%
    												</th>
   													 <th></th>
   													 <th></th>
   													 <th></th>
   													 <th></th>
													</tr>

                                                    </tbody>
                                                </table>';
                   
 if(!$mail->Send()){
      echo "Mailer Error: " . $mail->ErrorInfo;
   }else{
       return 'send';
   }  
        
?>