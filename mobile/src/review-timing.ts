import { Alert } from 'react-native';

export function reviewTiming(command:string){
  return new Promise<boolean>(resolve=>Alert.alert('Send this proposal to Buddy?',
    command+'\nOnly this command goes to your backend. Device labels and IDs stay local. Review the resulting proposal separately before execution.',
    [{text:'Cancel',style:'cancel',onPress:()=>resolve(false)},{text:'Send proposal',onPress:()=>resolve(true)}],
    {cancelable:true,onDismiss:()=>resolve(false)}));
}
