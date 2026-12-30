// The same drive pinout as the Arduino rover in Robotics Studio.
// All control decisions live in the editable sketch, including obstacle handling.
export const roverSketch = `#include <Servo.h>

Servo lift;
Servo claw;
char mode = 'A';
int leftState = 0;
int rightState = 0;
unsigned long lastLog = 0;

void setup() {
  Serial.begin(9600);
  pinMode(4, OUTPUT);
  pinMode(7, OUTPUT);
  pinMode(8, OUTPUT);
  pinMode(12, OUTPUT);
  pinMode(5, OUTPUT);
  pinMode(6, OUTPUT);
  digitalWrite(5, HIGH);
  digitalWrite(6, HIGH);
  pinMode(13, OUTPUT);
  pinMode(2, INPUT);
  lift.attach(9);
  claw.attach(10);
  lift.write(45);
  claw.write(130);
}

// 0 означает отсутствие эха. Оба датчика измеряют сантиметры.
int front = 0;
int rear = 0;
void readFront() {
  digitalWrite(13, LOW);
  delayMicroseconds(2);
  digitalWrite(13, HIGH);
  delayMicroseconds(10);
  digitalWrite(13, LOW);
  front = pulseIn(2, HIGH, 30000) / 58;
}

void readRear() {
  pinMode(3, OUTPUT);
  digitalWrite(3, LOW);
  delayMicroseconds(2);
  digitalWrite(3, HIGH);
  delayMicroseconds(10);
  digitalWrite(3, LOW);
  pinMode(3, INPUT);
  rear = pulseIn(3, HIGH, 30000) / 58;
}

// У каждого колеса свой мост. 1 вперёд, 0 тормоз, -1 назад.
void wheels(int left, int right) {
  if (left != leftState) {
    digitalWrite(4, left > 0);
    digitalWrite(7, left < 0);
    leftState = left;
  }
  if (right != rightState) {
    digitalWrite(8, right > 0);
    digitalWrite(12, right < 0);
    rightState = right;
  }
}

// В мониторе отправьте одну букву. A возвращает автоматический режим.
void commands() {
  while (Serial.available() > 0) {
    char key = Serial.read();
    if (key == 'F' || key == 'B' || key == 'L' || key == 'R' || key == 'S' || key == 'A') mode = key;
    if (key == 'U') lift.write(130);
    if (key == 'D') lift.write(45);
    if (key == 'O') claw.write(130);
    if (key == 'C') claw.write(40);
  }
}

void loop() {
  commands();
  readFront();
  delay(30);
  readRear();
  int left = analogRead(A0);
  int right = analogRead(A1);
  commands();
  char drive = mode;
  if (mode == 'A') {
    if (front == 0 || (left > 512 && right > 512)) drive = 'S';
    else if (front < 20) drive = 'B';
    else if (left > 512) drive = 'L';
    else if (right > 512) drive = 'R';
    else drive = 'F';
  }
  if (drive == 'F' && front >= 20) wheels(1, 1);
  else if (drive == 'B' && rear >= 20) wheels(-1, -1);
  else if (drive == 'L') wheels(-1, 1);
  else if (drive == 'R') wheels(1, -1);
  else wheels(0, 0);

  if (millis() - lastLog >= 200) {
    lastLog = millis();
    Serial.print("cm ");
    Serial.print(front);
    Serial.print("/");
    Serial.print(rear);
    Serial.print("  A0/A1 ");
    Serial.print(left);
    Serial.print("/");
    Serial.print(right);
    Serial.print("  L/R ");
    Serial.print(leftState);
    Serial.print("/");
    Serial.println(rightState);
  }
  delay(30);
}`;
